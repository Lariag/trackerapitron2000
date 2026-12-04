#!/usr/bin/env python3
"""The remote tracker's client: takes the tracker CLI's command line (as Tracker/track.py does) and has the
remote tracker server run it, printing what the CLI printed and exiting with its code, so a launcher or the GUI
uses it in place of track.py without noticing.

Its configuration is the project's tracker folder (`--dir`): `remote.json` there, ignored by git, says the project,
the server's addresses (tried in order: the first reachable one is used) and each user's key; the key sent is the
one of the `--user` in the command line, which every remote command needs (reads too). The files a command names
are read here and their texts sent; `export DIR` brings the export back into the local DIR; `download` replaces the
local tracker.db with the server's (the previous one kept as tracker.db.old) and rewrites the local dump.
Python's standard library only."""
import hashlib
import http.client
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.parse
import zipfile
from io import BytesIO

CONFIG_NAME = "remote.json"
DB_NAME = "tracker.db"
# How long to wait for a server address to answer the connection, before trying the next one, and for a reply
# once connected (the server gives a command 30 s, waiting included).
CONNECT_SECONDS = 3
# The address that answered last is tried first for this long, in seconds: away from the first address's network,
# each command would otherwise wait for it to fail first. Kept in the system's temporary folder, one file per
# configuration (its project and addresses), so nothing is written into a project.
REMEMBER_SECONDS = 10 * 60
REPLY_SECONDS = 60
# The options that name a file to read, and the `set` assignment that does: the same list as the server's.
FILE_OPTIONS = ("--file", "--body-file", "--set-file", "--old-file", "--new-file")
BODY_FROM_FILE = "body=@"


class ClientError(Exception):
    """A refusal of the client's own, printed like the CLI's: `track: ...` and exit code 1."""


# The command line read as the CLI reads it: the global options before the command name, the command and the rest.
# `--dir` is the local tracker folder, so it is taken out; `--user` stays in what is sent (the server reads it).
def split_command(args):
    folder, user, sent, i = None, None, [], 0
    while i < len(args) and args[i].startswith("-") and args[i] != "-":
        arg = args[i]
        if arg == "--dir" and i + 1 < len(args):
            folder, i = args[i + 1], i + 2
            continue
        if arg.startswith("--dir="):
            folder, i = arg[len("--dir="):], i + 1
            continue
        if arg == "--user" and i + 1 < len(args):
            user = args[i + 1]
            sent += [arg, args[i + 1]]
            i += 2
            continue
        if arg.startswith("--user="):
            user = arg[len("--user="):]
        sent.append(arg)
        i += 1
    command = args[i] if i < len(args) else None
    return folder, (user or "").strip() or None, sent, command, list(args[i + 1:])


# The command's arguments with each local file a file argument names replaced by `:N`, N its place in the list
# of texts sent with it; `-` (stdin) stays. A file that cannot be read is refused as the CLI refuses it.
def take_files(command, rest):
    texts, out, i = [], [], 0

    def text_of(path):
        if path == "-":
            return path
        try:
            with open(path, "rb") as f:
                texts.append(f.read().decode("utf-8"))
        except FileNotFoundError:
            raise ClientError(f"no such file: {path} (nothing was written)")
        except (OSError, UnicodeDecodeError) as error:
            raise ClientError(f"cannot read {path}: {error} (nothing was written)")
        return f":{len(texts) - 1}"

    while i < len(rest):
        arg = rest[i]
        option = next((o for o in FILE_OPTIONS if arg.startswith(o + "=")), None)
        if arg in FILE_OPTIONS and i + 1 < len(rest):
            out += [arg, text_of(rest[i + 1])]
            i += 2
            continue
        if option:
            arg = option + "=" + text_of(arg[len(option) + 1:])
        elif command == "set" and arg.startswith(BODY_FROM_FILE):
            arg = BODY_FROM_FILE + text_of(arg[len(BODY_FROM_FILE):])
        out.append(arg)
        i += 1
    return out, texts


# Whether the CLI will read its standard input: a text or file given as `-` (`note 4 -`, `--file -`, `body=-`,
# `body=@-`). Only then is it read and sent, so a caller with no input (the GUI) never blocks here.
def reads_stdin(args):
    return any(arg == "-" or arg.endswith("=-") or arg.endswith("=@-") for arg in args)


def load_config(folder):
    path = os.path.join(folder, CONFIG_NAME)
    try:
        with open(path, encoding="utf-8") as f:
            config = json.load(f)
    except FileNotFoundError:
        raise ClientError(f"no remote configuration: {path}")
    except (OSError, ValueError) as error:
        raise ClientError(f"cannot read {path}: {error}")
    if not config.get("project") or not config.get("urls"):
        raise ClientError(f"{path} needs a project and urls")
    return config


# The key of a user in the configuration (names compared ignoring case, as the tracker and the server do).
def key_of(config, user):
    for name, key in (config.get("keys") or {}).items():
        if name.casefold() == user.casefold():
            return key
    raise ClientError(f"no key for user '{user}' in {CONFIG_NAME}")


# Where this configuration's last answering address is remembered: a file named by its project and addresses.
def remembered_path(config):
    name = hashlib.sha256(json.dumps([config["project"], config["urls"]]).encode("utf-8")).hexdigest()[:16]
    return os.path.join(tempfile.gettempdir(), f"trackerapitron2000-{name}.json")


# The addresses in the order to try them: the one that answered last first, while it is fresh, then the rest in the
# configuration's order.
def addresses(config):
    urls = list(config["urls"])
    try:
        with open(remembered_path(config), encoding="utf-8") as f:
            last = json.load(f)
        if last["url"] in urls and time.time() - last["time"] < REMEMBER_SECONDS:
            urls.remove(last["url"])
            urls.insert(0, last["url"])
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return urls


# Remember the address that answered; failing to write it changes nothing but the next command's order.
def remember(config, url):
    try:
        with open(remembered_path(config), "w", encoding="utf-8") as f:
            json.dump({"url": url, "time": time.time()}, f)
    except OSError:
        pass


# POST a request to the first address that answers (the last one that did first), returning (status, content type,
# body). An address that does not answer the connection is skipped; once one is connected its answer stands (a write
# is never sent twice).
def post(config, endpoint, key, payload):
    body = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {key}"}
    errors = []
    for url in addresses(config):
        parts = urllib.parse.urlsplit(url)
        connection_type = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
        connection = connection_type(parts.hostname, parts.port, timeout=CONNECT_SECONDS)
        try:
            connection.connect()
        except OSError as error:
            errors.append(f"{error}")
            connection.close()
            continue
        remember(config, url)
        try:
            connection.sock.settimeout(REPLY_SECONDS)
            connection.request("POST", parts.path.rstrip("/") + endpoint, body, headers)
            response = connection.getresponse()
            return response.status, response.getheader("Content-Type", ""), response.read()
        except OSError as error:
            raise ClientError(f"the tracker server did not answer: {error}")
        finally:
            connection.close()
    raise ClientError(f"cannot reach the tracker server ({len(errors)} addresses tried): {'; '.join(errors)}")


# A reply that is the CLI's own result (or a refusal shaped like one): its outputs printed, its exit code returned.
def print_result(status, body):
    try:
        result = json.loads(body.decode("utf-8"))
        code, stdout, stderr = result["exit_code"], result["stdout"], result["stderr"]
    except (ValueError, KeyError, TypeError):
        raise ClientError(f"unexpected answer from the tracker server (HTTP {status})")
    # Line breaks as `\n` whatever system the server runs on; this console writes them its own way, as the CLI does.
    sys.stdout.write(stdout.replace("\r\n", "\n"))
    sys.stderr.write(stderr.replace("\r\n", "\n"))
    return code


# `download`: the server's database in place of the local one (kept as tracker.db.old), then the local dump
# rewritten by the local tracker, so git shows what changed.
def download(folder, status, content_type, body):
    if "json" in content_type:
        return print_result(status, body)
    database = os.path.join(folder, DB_NAME)
    temp = database + ".download"
    with open(temp, "wb") as f:
        f.write(body)
    if os.path.exists(database):
        os.replace(database, database + ".old")
    os.replace(temp, database)
    home = os.environ.get("TRACKER_HOME")
    if not home:
        with open(os.path.join(folder, "tool-path.txt"), encoding="utf-8") as f:
            home = f.read().strip()
    dumped = subprocess.run([sys.executable, os.path.join(home, "Tracker", "track.py"), "--dir", folder, "dump"])
    print(f"downloaded {database} ({len(body)} bytes); the previous one is {DB_NAME}.old")
    return dumped.returncode


# `export DIR`: the server's export unzipped into the local DIR, printed as the CLI prints it (the folder made).
def export(target, status, content_type, body):
    if "json" in content_type:
        return print_result(status, body)
    with zipfile.ZipFile(BytesIO(body)) as archive:
        top = sorted({name.replace("\\", "/").split("/")[0] for name in archive.namelist()})
        archive.extractall(target)
    print(os.path.join(target, top[0]) if top else target)
    return 0


def main(argv=None):
    for stream in (sys.stdout, sys.stderr, sys.stdin):
        if stream is not None:
            stream.reconfigure(encoding="utf-8")
    args = sys.argv[1:] if argv is None else argv
    try:
        folder, user, globals_, command, rest = split_command(args)
        if folder is None:
            raise ClientError("no tracker folder: pass --dir PATH (the project's Tracker folder)")
        config = load_config(folder)
        if user is None:
            raise ClientError("a remote command needs --user NAME")
        key = key_of(config, user)
        payload = {"project": config["project"]}
        if command == "download":
            payload["args"] = globals_ + [command]
            return download(folder, *post(config, "/download", key, payload))
        if command == "export":
            if len(rest) != 1 or not os.path.isdir(rest[0]):
                raise ClientError(f"not a folder: {rest[0] if rest else '(none given)'}")
            payload["args"] = globals_ + [command]
            return export(rest[0], *post(config, "/export", key, payload))
        rest, texts = take_files(command, rest)
        payload["args"] = globals_ + ([command] if command is not None else []) + rest
        payload["files"] = texts
        if reads_stdin(rest):
            payload["stdin"] = sys.stdin.buffer.read().decode("utf-8") if sys.stdin is not None else ""
        status, _, body = post(config, "/track", key, payload)
        return print_result(status, body)
    except ClientError as error:
        print(f"track: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
