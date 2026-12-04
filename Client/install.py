#!/usr/bin/env python3
"""Sets up the remote tracker in a project's tracker folder (the one with track.bat): copies the remote launchers
(track_remote.bat, track_remote, tracker_gui_remote.bat, find-remote.bat), writes remote-tool-path.txt (where this
repository is on this machine), makes remote.json from the example when the folder has none, and adds what must
stay out of git to the folder's .gitignore. Run again after pulling this repository to update the launchers; an
existing remote.json is never touched.

    python Client/install.py PATH_TO_THE_PROJECT_TRACKER_FOLDER"""
import os
import shutil
import stat
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATES = os.path.join(HERE, "Templates")
LAUNCHERS = ("find-remote.bat", "track_remote.bat", "track_remote", "tracker_gui_remote.bat")
# Local to each machine (the path, the keys) or a leftover of `download`: never in git.
IGNORED = ("remote.json", "remote-tool-path.txt", "tracker.db.old")


def main(argv):
    if len(argv) != 1 or not os.path.isfile(os.path.join(argv[0], "track.bat")):
        print("usage: install.py PATH_TO_THE_PROJECT_TRACKER_FOLDER (the folder with track.bat)", file=sys.stderr)
        return 1
    folder = argv[0]
    for name in LAUNCHERS:
        shutil.copyfile(os.path.join(TEMPLATES, name), os.path.join(folder, name))
    posix = os.path.join(folder, "track_remote")
    os.chmod(posix, os.stat(posix).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    with open(os.path.join(folder, "remote-tool-path.txt"), "w", encoding="utf-8") as f:
        f.write(os.path.dirname(HERE) + "\n")
    config = os.path.join(folder, "remote.json")
    if not os.path.exists(config):
        shutil.copyfile(os.path.join(TEMPLATES, "remote.example.json"), config)
        print(f"made {config}: fill in the project, the addresses and the keys")
    ignore = os.path.join(folder, ".gitignore")
    text = open(ignore, encoding="utf-8").read() if os.path.exists(ignore) else ""
    missing = [name for name in IGNORED if name not in text.splitlines()]
    if missing:
        with open(ignore, "a", encoding="utf-8", newline="\n") as f:
            if text and not text.endswith("\n"):
                f.write("\n")
            f.write("# The remote tracker: its local configuration and keys, and the database `download` replaced\n")
            f.write("".join(name + "\n" for name in missing))
    print(f"remote tracker set up in {folder}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
