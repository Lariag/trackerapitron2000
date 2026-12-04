<p align="center"><img src="Trackerapitron2000_logo.png" alt="trackerapitron2000"></p>

An add-on for [trackertron2000](https://github.com/Lariag/trackertron2000): its tracker over HTTPS. A server runs
the tracker CLI for several projects, and a client takes the CLI's command line and has the server run it. An agent
or the tracker GUI switches to it by using another launcher; nothing else changes.

It is useless on its own: it adds nothing to the tracker but a way to reach it. It is an external layer, and
trackertron2000 knows nothing about it. It wraps the tracker's CLI as it is, and relies on a few generic things the
tracker offers to anyone:

- every write names its user (`--user`), which the server reads to authenticate the request;
- options are taken by their full name only, so the server reads a command line as the CLI does;
- the GUI's `--cli PATH` runs another CLI in place of `track.py`, with the same arguments and output: here, the client.

Install trackertron2000 first; the server runs its own clone of it, at the same version as the projects' trackers.

- **Server** (`Server/TrackerApi`, .NET 10): `POST /track` runs one tracker command on a project and returns
  `{exit_code, stdout, stderr}`; `POST /download` returns the project's database; `POST /export` the CLI's
  export as a zip; `GET /health` says `up` (no key). It runs its own clone of trackertron2000's `Tracker/track.py`.
- **Client** (`Client/track_client.py`, Python, standard library only): reads the project's `Tracker/remote.json`,
  sends the command with the key of its `--user`, prints what came back and exits with its code.

## Using it with a project's tracker, step by step

A project whose tracker folder already works locally (`Tracker\track.bat`, `Tracker\tracker_gui.bat`):

1. **The server** (once): install it with podman (below). It has no projects and no keys yet.
2. **The project on the server**, one of two ways:
   - an existing tracker: copy the project's `Tracker/tracker.db` (or `tracker.dump.sql`), `tracker.sections.json` and
     `tracker.json` into the server's `DATA_DIR/projects/<PROJECT>/` (commit the local database first, to keep that
     point in git);
   - a new one: nothing to copy; the first command through the client is `init --language en|es` (step 5).
3. **The keys**: in the server's `DATA_DIR/keys.txt`, one line per name on that project (a key may be shared by
   several names; see "Keys and projects"):
   ```
   KEY_FOR_LARA   W  PROJECT  Lara
   KEY_FOR_CLAUDE W  PROJECT  Claude Opus 5.5
   ```
   Saved, it applies at once.
4. **The client in the project**: `python Client/install.py PATH_TO_THE_PROJECT/Tracker`, then fill in
   `Tracker/remote.json` (ignored by git, never committed):
   ```json
   {
     "project": "PROJECT",
     "urls": ["http://LOCAL_NETWORK_ADDRESS:PORT", "https://PUBLIC_ADDRESS"],
     "keys": {"Lara": "KEY_FOR_LARA", "Claude Opus 5.5": "KEY_FOR_CLAUDE"}
   }
   ```
   `project` is its name on the server; the addresses are tried in order (the first that answers is used).
5. **Use it**: the same commands as the local tracker, through the remote launchers, always with `--user`:
   ```
   Tracker\track_remote.bat --user "Lara" next
   Tracker\track_remote.bat --user "Lara" note 42 "A note"
   Tracker\track_remote.bat --user "Lara" init --language en      (a new project only)
   Tracker/track_remote --user "Lara" note 42 "A note
   on two lines"                                                  (POSIX shells: multi-line texts inline)
   ```
   The GUI: `Tracker\tracker_gui_remote.bat` with `--user "Lara"` written into its last line (as
   `tracker_gui.bat` has it), or given when launching it.
6. **A local copy when wanted**: `Tracker\track_remote.bat --user "Lara" download` puts the server's database in
   `Tracker/tracker.db` (the previous one kept as `tracker.db.old`) and rewrites the dump, ready to commit. The local
   launchers (`track.bat`, `tracker_gui.bat`) then read that copy; writing to it changes nothing on the server, and
   the next download replaces it.

What changes from the local tracker: every command names its user (reads too); `export DIR` and the files a
command reads (`--body-file`, `--file`, `body=@`...) stay local, the client sends their texts; `download` is new;
nothing else. When the server cannot be reached, the error says so and nothing is written.

### Instructions block for the project's agent

Paste it into the agent's instructions file in place of (or next to) the tracker's own block, adapting the names.

```markdown
## The tracker is remote

- The tracker runs on the remote tracker server: run every command as `Tracker\track_remote.bat --user "Claude <model>" <command>`
  (`Tracker/track_remote` from a POSIX shell, which keeps multi-line texts inline), the model being the one the
  session runs on (`--user "Claude Opus 5.5"`). Every command names its user, reads too; the key comes from
  `Tracker/remote.json` by that name.
- `Tracker\track.bat` and the local `Tracker/tracker.db` are a copy, refreshed only by `download` when the user asks:
  never write to them.
- A command refused with `not allowed` means no key for this user on this project: tell the user (keys are theirs
  to add on the server), never use another user's name.
- When the server cannot be reached, nothing was written: say so, and do not fall back to the local copy.
- Never read, print or commit `Tracker/remote.json`: it holds the keys.
```

## Keys and projects

The server's `keys.txt` (in its data folder, written by hand) has one line per access:

```
KEY PERMISSION PROJECT NAME
```

The key and the project have no spaces (a project is letters, digits, `-` and `_`); the permission is one letter,
`W` (read and write) or `R` (read only), in either case; the name is the rest of the line and may have spaces
(`Claude Opus 5.5`). A line without a `W` or `R` is skipped and logged. A read-only key runs every reading command
and is refused every write, and taking the whole project out (`download`, `export`); the web GUI then shows itself
read-only, without Export and Download DB. The server
enforces it: nothing changes in a project's tracker folder. A request runs only when its key, its project and the `--user` of its
command match one line (names ignoring case; the tracker records the name as the line spells it). The same name
can have several lines, one per project, each with its own key. A key can also be shared by several names of the
same project, if you choose: whoever holds it can then write as any of them. A key already used for another project,
or a malformed line, is skipped and logged (never the key). A line whose first character (spaces aside) is `#` is a comment: only whole
lines, so a key must not start with `#`. The file is read again whenever it changes: a changed key applies to the
next request, no restart needed.

A key for a new project: one line per user with the project's name. The project does not
exist until someone runs `init --language en|es` on it through the client; any other command is refused until then.

## What the server refuses or ignores

- A command without `--user`, or with two; a shortened option (`--use`): the tracker takes full names only.
- `--dir`: ignored, the server uses the project's own folder.
- A file argument (`--file`, `--body-file`, `--set-file`, `--old-file`, `--new-file`, `body=@`) that is not `-` or a
  file the client sent: the client reads local files and sends their texts, never a path.
- `export` as a command: the client sends it to `/export` and unzips the result locally.

One command runs at a time per project (another project never waits); a request has 30 s, waiting included.

## Client setup in a project

```
python Client/install.py PATH_TO_THE_PROJECT/Tracker
```

It copies `track_remote.bat`, `track_remote` (POSIX), `tracker_gui_remote.bat` and `find-remote.bat` into the
project's tracker folder, writes `remote-tool-path.txt` (where this repository is), makes `remote.json` from
`Client/Templates/remote.example.json` and adds both, and `tracker.db.old`, to the folder's `.gitignore`. Then fill
in `remote.json`: the project's name on the server, the server's addresses in the order to try them (the first one
that answers is used: the local network first, then the public one) and each user's key.

- `Tracker\track_remote.bat --user NAME <command>`: any tracker command, run by the server. Every command names its
  user, reads too.
- `Tracker\track_remote.bat --user NAME download`: the server's database in place of the local `tracker.db` (the
  previous one kept as `tracker.db.old`), and the local dump rewritten.
- `Tracker\tracker_gui_remote.bat --user NAME`: the GUI, every call going through the client.

## Server install (podman)

On the server, from a clone of this repository:

```
cp Server/podman/server.env.example Server/podman/server.env   # then fill it in: port, folders
sh Server/podman/install.sh
```

`install.sh` makes the data folder, puts `keys.txt` (mode 600) and `backups.txt` there from
`Server/podman/keys.example.txt` and `backups.example.txt` when they do not exist yet (all comments: they open nothing
and back up nothing until you add lines; an existing file is never touched), clones trackertron2000 into the cli folder,
builds the image, starts the container (`--restart=always`, a health check that restarts it if it stops answering)
and waits for `/health`. It starts at boot the way your server already starts its `--restart=always` containers.
Only if nothing does that yet (rootless podman): `systemctl --user enable podman-restart.service` starts every
container of your user created with `--restart=always`, and `loginctl enable-linger $USER` keeps your user's
services running with nobody logged in. Both affect all your containers, not only this one.
`sh Server/podman/update.sh` pulls both repositories and reinstalls; the data is never touched.

To move a project's tracker onto the server, copy its `tracker.db` (or its `tracker.dump.sql`),
`tracker.sections.json` and `tracker.json` into `DATA_DIR/projects/<PROJECT>/` before its first remote command.

The logs (`podman logs trackerapitron2000`) have one line per request: user, project, command, exit code, time.

A key, in PowerShell: `[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)) -replace '[+/=]', ''`.

## Backups

The server backs up the projects listed in `DATA_DIR/backups.txt`, written by hand like the keys file (`#` starts a
comment line). One line per project:

```
# project              every (hours)   keep   days
PruebaPhysicsworld1    5               8      30
```

- **every**: the least time between two backups, in hours. A backup is only taken when the project changed since its
  last one.
- **keep**: how many backups are kept at most (2 or more).
- **days**: the oldest age a backup is kept to; anything older is removed.

The kept backups are not the latest ones: their ages are spread from the interval to the oldest age, each a constant
ratio older than the one before (the ratio is whatever makes `keep` steps reach `days`; with the line above it is
about 2: 5 h, 10 h, 21 h, 42 h, 3.6 d, 7.2 d, 14.8 d, 30 d). So damage noticed late can still be undone from an older
backup. The ages are where the kept backups aim, not exact: each age band keeps its oldest backup, and a band can be
empty for a while until a younger backup ages into it. The server logs each project's ages when it reads the file,
and every backup taken or removed.

A project without a line has no backups; removing a line leaves that project's backups untouched. Decimals are allowed,
and changes apply without a restart. The backups are `DATA_DIR/backups/<project>/tracker_<date>_<time>Z.db.gz` (the
time in UTC), the project's database compressed, copied while no command runs on it. They are reached only from the
server's folder.

**Restoring a backup:**

```sh
podman stop trackerapitron2000
cd DATA_DIR/projects/PROJECT
cp tracker.db tracker.db.before-restore
gunzip -c ../../backups/PROJECT/tracker_YYYYMMDD_HHMMSSZ.db.gz > tracker.db
rm -f tracker.dump.sql              # rebuilt from the database by the next write
podman start trackerapitron2000
```

## Tests

`python Tests/test_e2e.py [--source PATH_TO_A_TRACKER_FOLDER]`, with the tracker's Python environment: builds and
starts the server on a free local port with a temporary data folder, and drives it through the client, comparing
every result with the local CLI on copies of the same database. `--source` copies that tracker's database (a
small one is made without it). Needs the .NET 10 SDK and trackertron2000 next to this repository (`--tracker PATH`
otherwise).
