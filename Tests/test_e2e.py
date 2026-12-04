"""End-to-end tests of the remote tracker: the real server (built and started here on a free localhost port) with
a temporary data folder, driven through the real client, its results compared with the local tracker CLI run on
copies of the same database. Nothing outside the temporary folder is written. HIGH TIME: about 12 minutes with a
large tracker (a 67 MB database) as --source, as every check runs both CLIs and copies the database.

    python Tests/test_e2e.py [--source PATH_TO_A_TRACKER_FOLDER] [--tracker PATH_TO_TRACKERTRON2000]

--source: the tracker folder whose database is copied for the tests (a project's Tracker/); without it, a small one
is made. --tracker: the tracker repository (default: trackertron2000 next to this repository). The Python running
this runs the tracker and the client too, so it must be the tracker's environment.

Index:
- health: the server answers without a key
- read parity: every read command, remote and local, the same output and exit code (report without its ages)
- write parity: one sequence of writes (files, stdin, two files in one command, questions, ranks, close, delete),
  remote and local, the same outputs; then the downloaded database's dump equals the local one, dates aside
- authentication: no key, a wrong key, another user's, another project's, a duplicated key's second line, a
  malformed line, a commented line, a line without W or R; a key shared by two names of one project, refused to a
  third; names ignoring case and stored as the keys file spells them; a key changed in the file applies
  at once
- permissions: a read-only key runs every read and is refused every write, the download and the export
- favicon: asked with the key (none: refused); a project's own icon made on the first request, kept in the data's
  cache folder (never the project's), its slices from the project's items; made again after an add or a delete only
  when old enough; a project not initialized gets the default icon; a read-only key gets it too
- backups: a plan's first backup (the database, compressed); none when the project did not change, one after a change;
  thinned to the plan's count, none older than its days, the newest kept; a project without a line has none; a removed
  line leaves its backups; a malformed line logged
- refusals: raw export, server paths in file arguments, an out-of-range file, no user, two users, a shortened
  option, `--dir` ignored; init: an existing project, a registered new one (created, in its language), an
  unregistered one, a name that is a path; any other command on a project not initialized
- client: unreadable files refused as the CLI refuses them, a usage error's code, no key for the user, no
  configuration, no address reachable, the first address unreachable (every test goes through that fallback)
- download: the server's database in place, the previous one as tracker.db.old, the local dump rewritten
- export: the export unzipped locally, the same files as a local export
- concurrent writes: all land, one at a time, in one project, none lost
- GUI: the GUI's CLI bridge with --cli (the client) reads what it reads locally
"""
import argparse
import gzip
import json
import math
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
from datetime import datetime, timedelta, timezone
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLIENT = os.path.join(REPO, "Client", "track_client.py")
SERVER_PROJECT = os.path.join(REPO, "Server", "TrackerApi")
SERVER_DLL = os.path.join(SERVER_PROJECT, "bin", "Release", "net10.0", "TrackerApi.dll")
PYTHON = sys.executable
SOURCE = None
TRACKER_HOME = os.path.join(os.path.dirname(REPO), "trackertron2000")

# The test keys, by (project, name). Never real ones: the server here only lives as long as the tests.
KEYS = {("Physics", "Lara"): "lara-super-important-project", ("Physics", "Claude Opus 5.5"): "claude-physics-1",
        ("Writes", "Lara"): "lara-writes-1", ("Small", "Lara"): "lara-small-1",
        ("Fresh", "Lara"): "lara-fresh-1", ("Physics", "Someone"): "duplicated-key"}
KEYS_TEXT = "# the test keys\n   # an indented comment: ignored too\n" + "\n".join(
    f"{key} W {project} {name}" for (project, name), key in KEYS.items()) + (
    "\nduplicated-key w Small Other\n"  # a key already used for another project: this line is skipped
    "claude-physics-1 W Physics Claude Fable 5.2\n"  # a key shared by two names of one project
    "reader-small-1 r Small Reader\n"  # read only (the letter in either case)
    "no-permission-1 Small Nobody\n"  # no W or R: skipped (Small would be read as the permission)
    "bad-permission-1 X Small Nobody\n"  # a letter that is neither: skipped
    "only-two W Small\n"              # a malformed line: skipped
    "#comment-key W Small Lara\n"     # a comment, even shaped like a line: never a key
    "\n")
# The least time between two regenerations of a project's icon, for the test server: one minute, so an add right after
# the first icon is made is held back, while a test can still wait for one by making the icon old.
FAVICON_MINUTES = 1
DATE = re.compile(r"\d{4}-\d\d-\d\d( \d\d:\d\d)?")


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def tracker_files(folder):
    return [name for name in ("tracker.db", "tracker.dump.sql", "tracker.sections.json", "tracker.json")
            if os.path.exists(os.path.join(folder, name))]


class RemoteTrackerTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.mkdtemp(prefix="trackerapi-e2e-")
        cls.data = os.path.join(cls.temp, "data")
        projects = os.path.join(cls.data, "projects")
        source = SOURCE or cls.make_source()
        # The projects: Physics (reads only), Writes (the write sequence), Small (a fresh small one); Fresh is
        # registered but not initialized. Physics and Writes each have a local twin, a copy of the same database.
        for name in ("Physics", "Writes"):
            for folder in (os.path.join(projects, name), os.path.join(cls.temp, "local", name)):
                os.makedirs(folder)
                for file in tracker_files(source):
                    shutil.copyfile(os.path.join(source, file), os.path.join(folder, file))
        cls.local_cli("init", "--language", "en", folder=os.path.join(projects, "Small"))
        cls.local_cli("add", "feature", "Small item", folder=os.path.join(projects, "Small"))
        with open(os.path.join(cls.data, "keys.txt"), "w", encoding="utf-8") as f:
            f.write(KEYS_TEXT)
        # The client's side of each project: its remote.json (an unreachable address first) and tool-path.txt.
        cls.dead_url = f"http://127.0.0.1:{free_port()}"
        cls.port = free_port()
        cls.url = f"http://127.0.0.1:{cls.port}"
        for project in ("Physics", "Writes", "Small", "Fresh"):
            cls.write_client(project)
        cls.start_server()

    @classmethod
    def tearDownClass(cls):
        cls.server.kill()
        cls.server.wait()
        cls.server_log.close()
        shutil.rmtree(cls.temp, ignore_errors=True)

    # A small tracker folder made by the local CLI, when no --source is given.
    @classmethod
    def make_source(cls):
        source = os.path.join(cls.temp, "source")
        cls.local_cli("init", "--language", "en", folder=source)
        for n in range(1, 13):
            cls.local_cli("add", "feature" if n % 3 else "bug", f"Item {n}", "--subject", f"S{n % 4}",
                          *(["--rank", "1"] if n % 2 else []), folder=source)
            cls.local_cli("note", str(n), f"note on #{n} about #{max(1, n - 1)}", folder=source)
        cls.local_cli("ask", "3", "why?", folder=source)
        cls.local_cli("close", "2", "done", folder=source)
        return source

    @classmethod
    def write_client(cls, project, urls=None, keys=None):
        folder = os.path.join(cls.temp, "client", project)
        os.makedirs(folder, exist_ok=True)
        config = {"project": project, "urls": urls or [cls.dead_url, cls.url],
                  "keys": keys if keys is not None else {name: key for (p, name), key in KEYS.items() if p == project}}
        with open(os.path.join(folder, "remote.json"), "w", encoding="utf-8") as f:
            json.dump(config, f)
        with open(os.path.join(folder, "tool-path.txt"), "w", encoding="utf-8") as f:
            f.write(TRACKER_HOME + "\n")
        return folder

    @classmethod
    def start_server(cls):
        build = subprocess.run(["dotnet", "build", "-c", "Release", "--nologo", "-v", "q"], cwd=SERVER_PROJECT,
                               capture_output=True, text=True)
        if build.returncode != 0:
            raise RuntimeError("the server does not build:\n" + build.stdout[-3000:])
        cls.server_log = open(os.path.join(cls.temp, "server.log"), "w", encoding="utf-8")
        cls.server = subprocess.Popen(
            ["dotnet", SERVER_DLL, "--urls", cls.url, f"--Tracker:DataDir={cls.data}",
             f"--Tracker:TrackerDir={TRACKER_HOME}", f"--Tracker:Python={PYTHON}",
             f"--Tracker:FaviconMinutes={FAVICON_MINUTES}", "--Tracker:BackupCheckSeconds=1"],
            cwd=os.path.dirname(SERVER_DLL), stdout=cls.server_log, stderr=subprocess.STDOUT)
        for _ in range(150):
            try:
                with urllib.request.urlopen(cls.url + "/health", timeout=1) as response:
                    if response.read() == b"up":
                        return
            except OSError:
                time.sleep(0.2)
        raise RuntimeError("the server did not start; see its log")

    # --- running things ---

    # The local tracker CLI on a folder, as a user; (exit code, stdout, stderr) with stdout's line breaks as `\n`.
    @classmethod
    def local_cli(cls, *args, folder, user="Lara", stdin=None):
        command = [PYTHON, os.path.join(TRACKER_HOME, "Tracker", "track.py"), "--dir", folder]
        command += ["--user", user] if user else []
        return cls.run_process(command + list(args), stdin)

    def local(self, project, *args, user="Lara", stdin=None):
        return self.local_cli(*args, folder=os.path.join(self.temp, "local", project), user=user, stdin=stdin)

    # The client on a project's client folder, as a user (None: no --user).
    def remote(self, project, *args, user="Lara", stdin=None, folder=None):
        command = [PYTHON, CLIENT, "--dir", folder or os.path.join(self.temp, "client", project)]
        command += ["--user", user] if user else []
        return self.run_process(command + list(args), stdin)

    @staticmethod
    def run_process(command, stdin=None):
        result = subprocess.run(command, capture_output=True, input=None if stdin is None else stdin.encode("utf-8"))
        text = lambda data: data.decode("utf-8").replace("\r\n", "\n")
        return result.returncode, text(result.stdout), text(result.stderr)

    # A raw request to the server, as a client that does not behave would send it: (HTTP status, JSON reply).
    def raw(self, payload, key=None, endpoint="/track"):
        request = urllib.request.Request(self.url + endpoint, json.dumps(payload).encode("utf-8"),
                                         {"Content-Type": "application/json"})
        if key is not None:
            request.add_header("Authorization", f"Bearer {key}")
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    # The same command remotely and locally gives the same (exit code, stdout, stderr); dates compared as dates, as
    # a write's time may fall in another minute on each side.
    def same(self, project, *args, stdin=None, user="Lara"):
        remote = self.remote(project, *args, stdin=stdin, user=user)
        local = self.local(project, *args, stdin=stdin, user=user)
        undated = lambda result: tuple(DATE.sub("DATE", part) if isinstance(part, str) else part for part in result)
        self.assertEqual(undated(remote), undated(local), args)
        return remote

    def ids(self, project):
        return [row["item_id"] for row in json.loads(self.local(project, "--json", "list", "--all")[1])]

    # --- health ---

    def test_health(self):
        with urllib.request.urlopen(self.url + "/health", timeout=5) as response:
            self.assertEqual(response.read(), b"up")

    # --- read parity ---

    def test_read_parity(self):
        ids = self.ids("Physics")
        sample = sorted(set(ids[::max(1, len(ids) // 40)] + ids[-3:]))
        reads = [("list",), ("list", "--all"), ("--json", "list", "--all"), ("next",), ("next", "-n", "40"),
                 ("--json", "next"), ("questions",), ("--json", "questions"), ("users",), ("--json", "users"),
                 ("subjects",), ("refs", "--check"), ("sections", "--check"), ("list", "--search", "the a"),
                 ("list", "--sort", "mentions"), ("guide",)]
        for item in sample:
            reads += [("show", str(item)), ("--json", "show", str(item), "--expand"), ("history", str(item)),
                      ("refs", str(item)), ("sections", str(item))]
        for args in reads:
            self.same("Physics", *args)
        # The report counts minutes up to now: compared without them.
        drop_ages = lambda value: ({k: drop_ages(v) for k, v in value.items() if k not in ("minutes",)}
                                   if isinstance(value, dict) else [drop_ages(v) for v in value]
                                   if isinstance(value, list) else value)
        remote, local = self.remote("Physics", "report"), self.local("Physics", "report")
        self.assertEqual(remote[0], 0, remote[2])
        self.assertEqual(drop_ages(json.loads(remote[1])), drop_ages(json.loads(local[1])))

    # --- write parity ---

    def test_write_parity(self):
        files = os.path.join(self.temp, "files")
        os.makedirs(files, exist_ok=True)

        def file(name, text):
            path = os.path.join(files, name)
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(text)
            return path

        code, out, err = self.same("Writes", "add", "feature", "E2E: a remote item", "--subject", "E2E", "--rank", "1")
        self.assertEqual(code, 0, err)
        item = out.strip().lstrip("#")
        first = self.local("Writes", "sections", item)[1].splitlines()[0].lstrip("# ")
        steps = [
            (("set", item, "status=doing"), None),
            (("section", item, first, "--set-file", file("section.md", "Line one\r\nLine two: ünïcode\n")), None),
            (("replace", item, "--old-file", file("old.txt", "Line two"),
              "--new-file", file("new.txt", "Line two,\nnow two lines")), None),
            (("note", item, "An inline note about #1."), None),
            (("note", item, "--file", file("note.md", "\ufeffA note from a file with a BOM.")), None),
            (("note", item, "-"), "A note from stdin.\n"),
            (("note", item, "--file=" + file("note2.md", "A note given with --file=PATH.")), None),
            (("ask", item, "Is this a question?"), None),
            (("add-section", item, "### E2E subsection", "--body-file", "-"), "From stdin\nin two lines"),
            (("set", item, "title=E2E: renamed", "subject=E2E2"), None),
            (("rank", item, "2"), None),
            (("set", item, "rank=1"), None),
            (("add", "bug", "E2E: a second item", "--parent", item), None),
            (("rank", str(int(item) + 1), "1"), None),
            (("delete", str(int(item) + 1)), None),
            (("restore", str(int(item) + 1)), None),
            (("set", str(int(item) + 1), "status=postponed"), None),
            (("show", item), None),
            (("history", item), None),
        ]
        for args, stdin in steps:
            code, out, err = self.same("Writes", *args, stdin=stdin)
            self.assertEqual(code, 0, (args, err))
        question = self.local("Writes", "--json", "questions")[1]
        note = [q["note_id"] for q in json.loads(question) if str(q["item_id"]) == item][0]
        body = json.loads(self.local("Writes", "--json", "show", item)[1])["body"]
        for args, stdin in [(("answer", str(note), "Yes, answered."), None),
                            (("set", item, "body=@" + file("body.md", body + "\n\nA last line.")), None),
                            (("set", item, "body=@-"), body + "\n\nFrom stdin."),
                            (("close", item, "Closed from the e2e test."), None),
                            (("drop", str(int(item) + 1)), None)]:
            code, out, err = self.same("Writes", *args, stdin=stdin)
            self.assertEqual(code, 0, (args, err))
        # The server's database, downloaded, against the local one: the same dump, the dates aside.
        code, out, err = self.remote("Writes", "download")
        self.assertEqual(code, 0, err)
        dump = lambda folder: DATE.sub("DATE", open(os.path.join(folder, "tracker.dump.sql"), encoding="utf-8").read())
        local = os.path.join(self.temp, "local", "Writes")
        self.local_cli("dump", folder=local)
        self.assertEqual(dump(os.path.join(self.temp, "client", "Writes")), dump(local))

    # --- authentication ---

    def test_authentication(self):
        ask = lambda user="Lara", project="Physics": {"project": project, "args": ["--user", user, "list"]}
        not_allowed = {"exit_code": 1, "stdout": "", "stderr": "track: not allowed\n"}
        self.assertEqual(self.raw(ask()), (401, not_allowed))  # no key
        for payload, key in [(ask(), "wrong"), (ask("Claude Opus 5.5"), KEYS["Physics", "Lara"]),
                             (ask(project="Small"), KEYS["Physics", "Lara"]), (ask("Other", "Small"), "duplicated-key"),
                             (ask("Small", "only-two"), "only-two"), (ask(project="Nope"), KEYS["Physics", "Lara"])]:
            self.assertEqual(self.raw(payload, key), (401, not_allowed), payload)
        self.assertEqual(self.raw(ask(project="Small"), "comment-key")[0], 401)  # a comment line opens nothing
        # A shared key opens its project for each of its names, and for no other name.
        for user in ("Claude Opus 5.5", "Claude Fable 5.2"):
            self.assertEqual(self.raw(ask(user), KEYS["Physics", "Claude Opus 5.5"])[0], 200, user)
        self.assertEqual(self.raw(ask("Lara"), KEYS["Physics", "Claude Opus 5.5"])[0], 401)
        status, reply = self.raw(ask("Someone"), "duplicated-key")  # its first line stands
        self.assertEqual((status, reply["exit_code"]), (200, 0), reply)
        # A name in another case is the same user, and the tracker records it as the keys file spells it.
        code, _, err = self.remote("Small", "note", "1", "by lara", user="lara")
        self.assertEqual(code, 0, err)
        notes = json.loads(self.remote("Small", "--json", "show", "1")[1])["notes"]
        self.assertEqual(notes[-1]["user"], "Lara")
        # A key changed in the file applies to the next request, without a restart.
        keys = os.path.join(self.data, "keys.txt")
        try:
            with open(keys, "w", encoding="utf-8") as f:
                f.write(KEYS_TEXT.replace("lara-small-1", "lara-small-2"))
            self.assertEqual(self.raw(ask(project="Small"), "lara-small-1")[0], 401)
            self.assertEqual(self.raw(ask(project="Small"), "lara-small-2")[0], 200)
        finally:
            with open(keys, "w", encoding="utf-8") as f:
                f.write(KEYS_TEXT)
        self.assertEqual(self.raw(ask(project="Small"), "lara-small-1")[0], 200)
        # A line without a W or R permission opens nothing.
        for user, key in (("Nobody", "no-permission-1"), ("Nobody", "bad-permission-1")):
            self.assertEqual(self.raw(ask(user, "Small"), key)[0], 401, key)
        log = open(os.path.join(self.temp, "server.log"), encoding="utf-8").read()
        self.assertIn("keys file line", log)  # the skipped lines are logged...
        self.assertIn("expected 'key W|R project name'", log)
        for key in ("duplicated-key", "lara-small-1", "no-permission-1", "bad-permission-1"):
            self.assertNotIn(key, log)  # ...never their keys

    # --- permissions ---

    def test_read_only_key(self):
        reader = {"project": "Small", "args": None}
        send = lambda *args: self.raw(dict(reader, args=["--user", "Reader", *args]), "reader-small-1")
        # Every read runs; whoami says it cannot write.
        for args in (("list",), ("--json", "show", "1"), ("history", "1"), ("section", "1", "Specs"), ("questions",),
                     ("users",), ("report",), ("next",)):
            status, reply = send(*args)
            self.assertEqual((status, reply["exit_code"]), (200, 0), (args, reply))
        self.assertEqual(self.raw({"args": ["--user", "Reader", "whoami"]}, "reader-small-1", "/whoami")[1],
                         {"user": "Reader", "project": "Small", "write": False})
        self.assertEqual(self.raw({"args": ["--user", "Lara", "whoami"]}, KEYS["Small", "Lara"], "/whoami")[1]["write"], True)
        # The whole project does not go out to a key that only reads: no database, no export.
        refused = (403, {"exit_code": 1, "stdout": "", "stderr": "track: not allowed: this key can only read\n"})
        self.assertEqual(self.raw(dict(reader, args=["--user", "Reader", "download"]), "reader-small-1", "/download"), refused)
        self.assertEqual(self.raw(dict(reader, args=["--user", "Reader", "export"]), "reader-small-1", "/export"), refused)
        # Every write is refused, nothing written; a section read is a read, a section set a write.
        before = self.remote("Small", "--json", "show", "1")[1]
        for args in (("note", "1", "x"), ("add", "feature", "X"), ("set", "1", "title=X"), ("rank", "1", "1"),
                     ("close", "1"), ("delete", "1"), ("ask", "1", "?"), ("section", "1", "Specs", "--set", "x"),
                     ("section", "1", "Specs", "--set=x"), ("add-section", "1", "### X"), ("replace", "1", "a", "b"),
                     ("edit-note", "1", "x"), ("delete-note", "1"), ("restore-note", "1"),
                     ("dump",), ("init", "--language", "en"), ("nonsense",)):
            self.assertEqual(send(*args), (403, {"exit_code": 1, "stdout": "", "stderr": "track: not allowed: this key can only read\n"}), args)
        self.assertEqual(self.remote("Small", "--json", "show", "1")[1], before)

    # --- favicon ---

    def icon(self, project="Small", user="Lara", key=None):
        request = urllib.request.Request(self.url + "/favicon", json.dumps({"args": ["--user", user, "favicon"]}).encode(),
                                         {"Content-Type": "application/json",
                                          "Authorization": f"Bearer {key or KEYS[project, user]}"})
        with urllib.request.urlopen(request, timeout=60) as response:
            self.assertEqual(response.headers.get("Content-Type"), "image/svg+xml")
            return response.read().decode("utf-8")

    # The icon's slices: (colour, size in degrees), clockwise, from its SVG's arcs.
    def slices(self, svg):
        found = []
        for color, x0, y0, x1, y1 in re.findall(r'fill="(#\w+)" d="M ([\d.]+) ([\d.]+) A [\d. ]+ \d 1 ([\d.]+) ([\d.]+)', svg):
            a0 = math.degrees(math.atan2(float(y0) - 50, float(x0) - 50))
            a1 = math.degrees(math.atan2(float(y1) - 50, float(x1) - 50))
            found.append((color, round((a1 - a0) % 360)))
        return found

    def test_favicon(self):
        self.assertEqual(self.raw({"args": ["--user", "Lara", "favicon"]}, None, "/favicon")[0], 401)
        cached = os.path.join(self.data, "cache", "Small", "favicon.svg")
        # Small has features only: one slice, all of the ring, made now and kept in the cache.
        if os.path.exists(cached):
            os.remove(cached)
        svg = self.icon()
        self.assertTrue(os.path.isfile(cached))
        self.assertFalse(os.path.exists(os.path.join(self.data, "projects", "Small", "favicon.svg")))
        self.assertEqual((svg.count("<path"), 'fill="#4f8cff"' in svg), (1, True))  # a single feature slice, whole
        self.assertEqual(self.icon(user="Reader", key="reader-small-1"), svg)  # a read-only key gets it as well
        # An add while the icon is new: held back.
        self.assertEqual(self.remote("Small", "add", "bug", "A bug for the icon")[0], 0)
        time.sleep(3)
        self.assertEqual(self.icon(), svg)
        # Made old enough, the next add (or delete) makes it again, in the background: a bug slice appears.
        def aged_then(*command):
            old = time.time() - (FAVICON_MINUTES * 60 + 5)
            os.utime(cached, (old, old))
            self.assertEqual(self.remote("Small", *command)[0], 0)
            for _ in range(100):
                if os.path.getmtime(cached) > old + 1:
                    return self.icon()
                time.sleep(0.2)
            self.fail(f"the icon was not made again after {command}")
        colors = [color for color, _ in self.slices(aged_then("add", "bug", "Another bug"))]
        self.assertIn("#ff5f6d", colors)  # the bug colour
        bugs = [row["item_id"] for row in json.loads(self.remote("Small", "--json", "list")[1]) if row["type"] == "bug"]
        for item in bugs[:-1]:
            self.assertEqual(self.remote("Small", "delete", str(item))[0], 0)
        before = self.slices(self.icon())
        after = self.slices(aged_then("delete", str(bugs[-1])))
        self.assertNotEqual(after, before)
        self.assertNotIn("#ff5f6d", [color for color, _ in after])  # no bug left
        # A project not initialized: the default icon.
        default = open(os.path.join(REPO, "Web", "favicon.svg"), encoding="utf-8").read()
        status, _ = self.raw({"project": "Nope", "args": ["--user", "Lara", "list"]}, KEYS["Small", "Lara"])
        self.assertEqual(status, 401)
        fresh = os.path.join(self.data, "projects", "Fresh")
        if not os.path.exists(fresh):
            self.assertEqual(self.icon("Fresh"), default)

    # --- backups ---

    def write_backups(self, text):
        with open(os.path.join(self.data, "backups.txt"), "w", encoding="utf-8") as f:
            f.write(text)

    def backup_files(self, project="Small"):
        folder = os.path.join(self.data, "backups", project)
        return sorted(os.listdir(folder)) if os.path.isdir(folder) else []

    def wait_for(self, condition, seconds=20):
        for _ in range(int(seconds / 0.25)):
            if condition():
                return True
            time.sleep(0.25)
        return False

    def test_backups(self):
        # Every 1.8 s, 3 kept, none older than 0.0004 days (34.6 s): seconds, so the test runs in seconds.
        plan = "# test plan\nSmall 0.0005 3 0.0004\nbroken line\n"
        folder = os.path.join(self.data, "backups", "Small")
        try:
            self.write_backups(plan)
            self.assertTrue(self.wait_for(lambda: len(self.backup_files()) == 1), self.backup_files())
            first = os.path.join(self.data, "backups", "Small", self.backup_files()[0])
            with gzip.open(first, "rb") as f, open(os.path.join(self.data, "projects", "Small", "tracker.db"), "rb") as g:
                self.assertEqual(f.read(), g.read())  # the database itself, compressed
            with open(first, "rb") as f:
                sample = f.read()  # for the old backups put in by hand below (the first itself is thinned in time)

            def put(file_name):
                with open(os.path.join(folder, file_name), "wb") as f:
                    f.write(sample)
            time.sleep(4)  # more than the interval, nothing changed: no new backup
            self.assertEqual(len(self.backup_files()), 1)
            self.assertEqual(self.remote("Small", "note", "1", "a change to back up")[0], 0)
            self.assertTrue(self.wait_for(lambda: len(self.backup_files()) == 2), self.backup_files())
            # Older backups put in by hand: those past the oldest age go, and at most 3 stay, the newest among them.
            now = datetime.now(timezone.utc)
            name = lambda seconds: "tracker_" + (now - timedelta(seconds=seconds)).strftime("%Y%m%d_%H%M%S") + "Z.db.gz"
            for seconds in (8, 14, 20, 26, 60):
                put(name(seconds))
            newest = self.backup_files()[-1]
            self.assertTrue(self.wait_for(lambda: len(self.backup_files()) <= 3 and name(60) not in self.backup_files()),
                            self.backup_files())
            self.assertIn(newest, self.backup_files())
            self.assertEqual(self.backup_files("Physics"), [])  # no line, no backups
            # The line removed: the backups stay as they are, even one past the oldest age.
            self.write_backups("# no plans\n")
            time.sleep(1.5)
            put(name(90))
            kept = self.backup_files()
            time.sleep(3)
            self.assertEqual(self.backup_files(), kept)
            log = open(os.path.join(self.temp, "server.log"), encoding="utf-8").read()
            self.assertIn("backups file line 3 skipped", log)
            self.assertIn("backups of Small: every 0.0005 h, kept at ages", log)
        finally:
            self.write_backups("")

    # --- refusals ---

    def test_refusals(self):
        key = KEYS["Small", "Lara"]
        send = lambda *args, project="Small", files=None, k=key: self.raw(
            {"project": project, "args": list(args), "files": files or []}, k)
        refused = lambda status, reply, text: (self.assertEqual((status, reply["exit_code"]), (status, 1), reply),
                                               self.assertIn(text, reply["stderr"]))
        refused(*send("--user", "Lara", "export", "/tmp"), "export runs through the client")
        for args in (("note", "1", "--file", __file__), ("note", "1", f"--file={__file__}"),
                     ("add", "feature", "X", "--body-file", __file__), ("set", "1", f"body=@{__file__}"),
                     ("note", "1", "--file", ":3")):
            status, reply = send("--user", "Lara", *args)
            refused(status, reply, "a file argument must be '-' or a file the client sent")
        refused(*send("list"), "a remote command needs --user NAME")
        refused(*send("--use", "Lara", "list"), "a remote command needs --user NAME")  # no shortened options
        refused(*send("--user", "Lara", "--user", "Lara", "list"), "only one --user")
        status, reply = send("--user", "Lara", "--dir", "/nowhere", "list")  # ignored: the project's own folder
        self.assertEqual((status, reply["exit_code"]), (200, 0), reply)
        self.assertIn("Small item", reply["stdout"])
        status, reply = send("--user", "Lara", "init", "--language", "en")
        self.assertEqual(reply["exit_code"], 1)
        self.assertIn("already a tracker folder", reply["stderr"])
        # A registered project not initialized: nothing but init runs, and init makes it in its language.
        fresh = os.path.join(self.data, "projects", "Fresh")
        refused(*send("--user", "Lara", "list", project="Fresh", k=KEYS["Fresh", "Lara"]),
                "project not initialized: run init")
        self.assertFalse(os.path.exists(fresh))
        code, out, err = self.remote("Fresh", "init", "--language", "es")
        self.assertEqual(code, 0, err)
        self.assertTrue(os.path.isfile(os.path.join(fresh, "tracker.db")))
        self.assertEqual(self.remote("Fresh", "add", "spec", "Una spec")[:2], (0, "#1\n"))
        self.assertEqual(self.remote("Fresh", "sections", "1")[1].splitlines()[0], "## Qué es")
        self.assertEqual(self.raw({"project": "Nope", "args": ["--user", "Lara", "init", "--language", "en"]},
                                  key)[0], 401)
        self.assertEqual(self.raw({"project": "../Small", "args": ["--user", "Lara", "list"]}, key)[0], 401)
        self.assertFalse(os.path.exists(os.path.join(self.data, "projects", "Nope")))

    # --- client ---

    def test_client(self):
        missing, item = os.path.join(self.temp, "missing.md"), str(self.ids("Physics")[0])
        self.same("Physics", "note", item, "--file", missing)  # refused alike, nothing sent
        self.same("Physics", "note", item, "--file", self.temp)  # a folder: refused alike
        self.same("Physics", "show")  # a usage error: the CLI's code 2, as locally
        self.same("Physics", "show", "999999")
        self.assertEqual(self.remote("Physics", "list", user="Nobody"),
                         (1, "", "track: no key for user 'Nobody' in remote.json\n"))
        self.assertEqual(self.remote("Physics", "list", user=None), (1, "", "track: a remote command needs --user NAME\n"))
        empty = os.path.join(self.temp, "client", "empty")
        os.makedirs(empty, exist_ok=True)
        code, _, err = self.remote("Physics", "list", folder=empty)
        self.assertEqual(code, 1)
        self.assertIn("no remote configuration", err)
        dead = self.write_client("Dead", urls=[self.dead_url, self.dead_url], keys={"Lara": "x"})
        code, _, err = self.remote("Dead", "list", folder=dead)
        self.assertEqual(code, 1)
        self.assertIn("cannot reach the tracker server (2 addresses tried)", err)

    # --- download ---

    def test_download(self):
        folder = os.path.join(self.temp, "client", "Small")
        with open(os.path.join(folder, "tracker.db"), "wb") as f:
            f.write(b"the previous local database")
        code, out, err = self.remote("Small", "download")
        self.assertEqual(code, 0, err)
        self.assertIn("tracker.db.old", out)
        with open(os.path.join(folder, "tracker.db.old"), "rb") as f:
            self.assertEqual(f.read(), b"the previous local database")
        with open(os.path.join(folder, "tracker.db"), "rb") as f, \
                open(os.path.join(self.data, "projects", "Small", "tracker.db"), "rb") as g:
            self.assertEqual(f.read(), g.read())
        with open(os.path.join(folder, "tracker.dump.sql"), encoding="utf-8") as f:
            self.assertIn("Small item", f.read())

    # --- export ---

    def test_export(self):
        remote_dir, local_dir = (os.path.join(self.temp, name) for name in ("export_remote", "export_local"))
        os.makedirs(remote_dir)
        os.makedirs(local_dir)
        code, out, err = self.remote("Physics", "export", remote_dir)
        self.assertEqual(code, 0, err)
        exported = out.strip()
        self.assertTrue(os.path.isdir(exported) and os.path.dirname(exported) == remote_dir, out)
        local = self.local("Physics", "export", local_dir)[1].strip()
        listing = lambda top: sorted(os.path.relpath(os.path.join(d, f), top) for d, _, fs in os.walk(top) for f in fs)
        self.assertEqual(listing(exported), listing(local))
        self.assertGreater(len(listing(exported)), 3)
        self.assertEqual(self.remote("Physics", "export", os.path.join(self.temp, "nowhere"))[0], 1)

    # --- concurrent writes ---

    def test_concurrent_writes(self):
        results = []
        threads = [threading.Thread(target=lambda n=n: results.append(self.remote("Small", "note", "1", f"parallel {n}")))
                   for n in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual([code for code, _, _ in results], [0] * 8, results)
        written = sorted(int(out.split()[1]) for _, out, _ in results)
        self.assertEqual(len(set(written)), 8)
        notes = json.loads(self.remote("Small", "--json", "show", "1")[1])["notes"]
        self.assertEqual(sorted(n["text"] for n in notes if n["text"].startswith("parallel")),
                         [f"parallel {n}" for n in range(8)])

    # --- GUI ---

    def test_gui_bridge(self):
        sys.path.insert(0, os.path.join(TRACKER_HOME, "TrackerGui"))
        from cli import Tracker
        remote = Tracker(os.path.join(self.temp, "client", "Physics"), "Lara", CLIENT)
        local = Tracker(os.path.join(self.temp, "local", "Physics"), "Lara")
        self.assertEqual(remote.list(), local.list())
        item = self.ids("Physics")[0]
        self.assertEqual(remote.show(item), local.show(item))
        self.assertEqual(remote.history(item), local.history(item))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--source")
    parser.add_argument("--tracker")
    options, rest = parser.parse_known_args()
    SOURCE = options.source
    TRACKER_HOME = options.tracker or TRACKER_HOME
    unittest.main(argv=[sys.argv[0]] + rest, verbosity=2)
