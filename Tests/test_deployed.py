"""Tests against a deployed remote tracker server, through the real client, its results compared with the local tracker
CLI run on a copy of the server's own database (downloaded by the test). It WRITES to the project (items and notes as
the test's user): run it only on a project whose database can be restored afterwards.

    TRACK_TEST_KEY=... python Tests/test_deployed.py --url https://SERVER --project PROJECT --user USER
                                                     --source PATH_TO_THE_PROJECT_TRACKER_FOLDER [--tracker PATH]

--source: a tracker folder of the same project (its tracker.sections.json and tracker.json are used for the local
copy). The key is read from TRACK_TEST_KEY, never from the command line. The Python running this runs the tracker and
the client too, so it must be the tracker's environment. HIGH TIME: about a minute or two, mostly network.

Index:
- health and whoami: the server answers; the key's user and project, and that it may write
- read parity: reads of the server and of the local copy give the same outputs (a sample of items)
- write parity: one sequence of writes on the server and on the local copy, then the same dump, dates aside
- authentication: no key, a wrong key, the right key for another name; a shortened option
- refusals: raw export, a server path in a file argument, two users
- favicon: the project's icon as SVG; download and export through the client
- concurrent writes: all land, none lost
- GUI: the GUI's CLI bridge through the client reads what the local copy reads
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLIENT = os.path.join(REPO, "Client", "track_client.py")
PYTHON = sys.executable
TRACKER_HOME = os.path.join(os.path.dirname(REPO), "trackertron2000")
URL = PROJECT = USER = SOURCE = None
KEY = os.environ.get("TRACK_TEST_KEY", "")
DATE = re.compile(r"\d{4}-\d\d-\d\d( \d\d:\d\d)?")
MARK = "Deployed test"
# A user agent of the test's own: a proxy in front of the server (Cloudflare) refuses Python's default one.
AGENT = "trackertron2000-deployed-test"  # in every title and note this test writes, to find them afterwards


class DeployedServerTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        if not (URL and PROJECT and USER and SOURCE and KEY):
            raise unittest.SkipTest("needs --url, --project, --user, --source and TRACK_TEST_KEY")
        cls.temp = tempfile.mkdtemp(prefix="trackerapi-deployed-")
        cls.client = os.path.join(cls.temp, "client")
        cls.local_dir = os.path.join(cls.temp, "local")
        for folder in (cls.client, cls.local_dir):
            os.makedirs(folder)
            for name in ("tracker.sections.json", "tracker.json"):
                shutil.copyfile(os.path.join(SOURCE, name), os.path.join(folder, name))
        with open(os.path.join(cls.client, "remote.json"), "w", encoding="utf-8") as f:
            json.dump({"project": PROJECT, "urls": [URL], "keys": {USER: KEY}}, f)
        with open(os.path.join(cls.client, "tool-path.txt"), "w", encoding="utf-8") as f:
            f.write(TRACKER_HOME + "\n")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.temp, ignore_errors=True)

    # --- running things ---

    @staticmethod
    def run_process(command, stdin=None):
        result = subprocess.run(command, capture_output=True, input=None if stdin is None else stdin.encode("utf-8"))
        text = lambda data: data.decode("utf-8").replace("\r\n", "\n")
        return result.returncode, text(result.stdout), text(result.stderr)

    def remote(self, *args, stdin=None, user=None):
        return self.run_process([PYTHON, CLIENT, "--dir", self.client, "--user", user or USER, *args], stdin)

    def local(self, *args, stdin=None):
        return self.run_process([PYTHON, os.path.join(TRACKER_HOME, "Tracker", "track.py"), "--dir", self.local_dir,
                                 "--user", USER, *args], stdin)

    # The server's database now, downloaded through the client, and made the local copy's.
    def snapshot(self):
        code, _, err = self.remote("download")
        self.assertEqual(code, 0, err)
        shutil.copyfile(os.path.join(self.client, "tracker.db"), os.path.join(self.local_dir, "tracker.db"))
        dump = os.path.join(self.local_dir, "tracker.dump.sql")
        if os.path.exists(dump):
            os.remove(dump)

    # The same command on the server and on the local copy: the same exit code and outputs, dates compared as dates.
    def same(self, *args, stdin=None):
        remote, local = self.remote(*args, stdin=stdin), self.local(*args, stdin=stdin)
        undated = lambda result: tuple(DATE.sub("DATE", part) if isinstance(part, str) else part for part in result)
        self.assertEqual(undated(remote), undated(local), args)
        return remote

    # A raw request, as a client that does not behave would send it: (HTTP status, JSON reply or the raw bytes).
    def raw(self, payload, key, endpoint="/track"):
        request = urllib.request.Request(URL + endpoint, json.dumps(payload).encode("utf-8"),
                                         {"Content-Type": "application/json", "User-Agent": AGENT})
        if key is not None:
            request.add_header("Authorization", f"Bearer {key}")
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                body = response.read()
                kind = response.headers.get("Content-Type", "")
                return response.status, json.loads(body) if "json" in kind else body
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    # --- health and whoami ---

    def test_health_and_whoami(self):
        with urllib.request.urlopen(urllib.request.Request(URL + "/health", headers={"User-Agent": AGENT}),
                                    timeout=30) as response:
            self.assertEqual(response.read(), b"up")
        status, who = self.raw({"args": ["--user", USER, "whoami"]}, KEY, "/whoami")
        self.assertEqual((status, who), (200, {"user": USER, "project": PROJECT, "write": True}))

    # --- read parity ---

    def test_read_parity(self):
        self.snapshot()
        ids = [row["item_id"] for row in json.loads(self.local("--json", "list", "--all")[1])]
        sample = sorted(set(ids[::max(1, len(ids) // 15)] + ids[-2:]))
        reads = [("list",), ("--json", "list", "--all"), ("next", "-n", "30"), ("questions",), ("users",), ("subjects",),
                 ("refs", "--check"), ("sections", "--check"), ("list", "--search", "the planet")]
        for item in sample:
            reads += [("show", str(item)), ("--json", "show", str(item), "--expand"), ("history", str(item)),
                      ("refs", str(item))]
        for args in reads:
            self.same(*args)

    # --- write parity ---

    def test_write_parity(self):
        self.snapshot()
        files = os.path.join(self.temp, "files")
        os.makedirs(files, exist_ok=True)

        def file(name, text):
            path = os.path.join(files, name)
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(text)
            return path

        code, out, err = self.same("add", "feature", f"{MARK}: a remote item", "--subject", "Tests")
        self.assertEqual(code, 0, err)
        item = out.strip().lstrip("#")
        first = self.local("sections", item)[1].splitlines()[0].lstrip("# ")
        steps = [
            (("set", item, "status=doing"), None),
            (("section", item, first, "--set-file", file("section.md", "Line one\r\nLine two: ünïcode\n")), None),
            (("replace", item, "--old-file", file("old.txt", "Line two"),
              "--new-file", file("new.txt", "Line two,\nnow two lines")), None),
            (("note", item, f"{MARK}: an inline note."), None),
            (("note", item, "--file", file("note.md", f"\ufeff{MARK}: a note from a file with a BOM.")), None),
            (("note", item, "-"), f"{MARK}: a note from stdin.\n"),
            (("ask", item, f"{MARK}: a question?"), None),
            (("add-section", item, "### Deployed subsection", "--body-file", "-"), "From stdin\nin two lines"),
            (("set", item, f"title={MARK}: renamed"), None),
            (("add", "bug", f"{MARK}: a child", "--parent", item), None),
            (("rank", str(int(item) + 1), "1"), None),
            (("delete", str(int(item) + 1)), None),
            (("restore", str(int(item) + 1)), None),
            (("show", item), None),
            (("history", item), None),
        ]
        for args, stdin in steps:
            code, _, err = self.same(*args, stdin=stdin)
            self.assertEqual(code, 0, (args, err))
        note = [q["note_id"] for q in json.loads(self.local("--json", "questions")[1]) if str(q["item_id"]) == item][0]
        for args in (("answer", str(note), f"{MARK}: answered."), ("close", item, f"{MARK}: closed."),
                     ("drop", str(int(item) + 1))):
            code, _, err = self.same(*args)
            self.assertEqual(code, 0, (args, err))
        # The server's database, downloaded, against the local copy: the same dump, the dates aside.
        code, _, err = self.remote("download")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.local("dump")[0], 0)
        dump = lambda folder: DATE.sub("DATE", open(os.path.join(folder, "tracker.dump.sql"), encoding="utf-8").read())
        self.assertEqual(dump(self.client), dump(self.local_dir))

    # --- authentication ---

    def test_authentication(self):
        ask = lambda user=USER: {"args": ["--user", user, "list"]}
        not_allowed = {"exit_code": 1, "stdout": "", "stderr": "track: not allowed\n"}
        self.assertEqual(self.raw(ask(), None), (401, not_allowed))
        self.assertEqual(self.raw(ask(), KEY + "-wrong"), (401, not_allowed))
        self.assertEqual(self.raw(ask("Someone Else"), KEY), (401, not_allowed))
        status, reply = self.raw({"args": ["--use", USER, "list"]}, KEY)  # no shortened options
        self.assertEqual((status, reply["stderr"]), (400, "track: a remote command needs --user NAME\n"))

    # --- refusals ---

    def test_refusals(self):
        send = lambda *args: self.raw({"args": ["--user", USER, *args]}, KEY)
        status, reply = send("export", "/tmp")
        self.assertIn("export runs through the client", reply["stderr"])
        status, reply = send("note", "1", "--file", "/etc/passwd")
        self.assertIn("a file argument must be '-' or a file the client sent", reply["stderr"])
        status, reply = self.raw({"args": ["--user", USER, "--user", USER, "list"]}, KEY)
        self.assertEqual(reply["stderr"], "track: only one --user\n")

    # --- favicon, download, export ---

    def test_favicon_download_export(self):
        status, svg = self.raw({"args": ["--user", USER, "favicon"]}, KEY, "/favicon")
        self.assertEqual(status, 200)
        self.assertTrue(svg.startswith(b"<svg") and b"<path" in svg, svg[:80])
        code, out, err = self.remote("download")
        self.assertEqual(code, 0, err)
        with open(os.path.join(self.client, "tracker.db"), "rb") as f:
            self.assertEqual(f.read(15), b"SQLite format 3")
        target = os.path.join(self.temp, "export")
        os.makedirs(target)
        code, out, err = self.remote("export", target)
        self.assertEqual(code, 0, err)
        exported = out.strip()
        self.assertTrue(os.path.isfile(os.path.join(exported, "Next steps.md")), out)

    # --- concurrent writes ---

    def test_concurrent_writes(self):
        code, out, err = self.remote("add", "debt", f"{MARK}: concurrent notes", "--subject", "Tests")
        self.assertEqual(code, 0, err)
        item = out.strip().lstrip("#")
        results = []
        threads = [threading.Thread(target=lambda n=n: results.append(self.remote("note", item, f"{MARK}: parallel {n}")))
                   for n in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual([code for code, _, _ in results], [0] * 8, results)
        notes = json.loads(self.remote("--json", "show", item)[1])["notes"]
        self.assertEqual(sorted(n["text"] for n in notes), sorted(f"{MARK}: parallel {n}" for n in range(8)))
        self.assertEqual({n["user"] for n in notes}, {USER})

    # --- GUI ---

    def test_gui_bridge(self):
        self.snapshot()
        sys.path.insert(0, os.path.join(TRACKER_HOME, "TrackerGui"))
        from cli import Tracker
        remote = Tracker(self.client, USER, CLIENT)
        local = Tracker(self.local_dir, USER)
        self.assertEqual(remote.list(), local.list())
        item = remote.list()[-1]["item_id"]
        self.assertEqual(remote.show(item), local.show(item))
        self.assertEqual(remote.history(item), local.history(item))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ("--url", "--project", "--user", "--source", "--tracker"):
        parser.add_argument(name)
    options, rest = parser.parse_known_args()
    URL, PROJECT, USER, SOURCE = (options.url or "").rstrip("/"), options.project, options.user, options.source
    TRACKER_HOME = options.tracker or TRACKER_HOME
    unittest.main(argv=[sys.argv[0]] + rest, verbosity=2)
