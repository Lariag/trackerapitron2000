#!/bin/sh
# Installs (or reinstalls) the remote tracker's server with podman, from this repository's checkout:
#   1. reads server.env (next to this script; copy server.env.example and fill it in first),
#   2. makes the data folder and clones the tracker into the cli folder when missing, and puts keys.txt and
#      backups.txt there from their examples when they do not exist yet (an existing one is never touched),
#   3. builds the image and (re)starts the container, restarting on its own (and at boot, with podman-restart),
#   4. waits until /health answers.
# Safe to run again: the data and the cli folders are never touched once they exist. update.sh updates the code.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
if [ ! -f "$here/server.env" ]; then
    echo "install.sh: no server.env: copy server.env.example to server.env and fill it in" >&2
    exit 1
fi
. "$here/server.env"
case "$PORT" in ''|*[!0-9]*) echo "install.sh: PORT in server.env is not a number" >&2; exit 1;; esac

mkdir -p "$DATA_DIR/projects"
# The settings files from their examples, only when missing: all comments, so they open nothing and back up nothing.
[ -f "$DATA_DIR/keys.txt" ] || cp "$here/keys.example.txt" "$DATA_DIR/keys.txt"
[ -f "$DATA_DIR/backups.txt" ] || cp "$here/backups.example.txt" "$DATA_DIR/backups.txt"
chmod 600 "$DATA_DIR/keys.txt"
if [ ! -f "$CLI_DIR/Tracker/track.py" ]; then
    git clone "$TRACKER_REPO" "$CLI_DIR"
fi

podman build -f "$here/Containerfile" -t "$NAME" "$repo"
podman rm -f "$NAME" >/dev/null 2>&1 || true
# :Z relabels the folders for SELinux hosts; harmless elsewhere.
# The health check asks the API's /health every minute (after 30 s to start); three failures in a row mark the
# container unhealthy and restart it (podman 4.3 or newer): a server that hangs without exiting, which
# --restart=always alone does not notice. podman ps shows (healthy) or (unhealthy).
podman run -d --name "$NAME" --restart=always \
    --health-cmd 'python3 -c "import sys, urllib.request as u; sys.exit(u.urlopen(\"http://127.0.0.1:8080/health\", timeout=4).read() != b\"up\")"' \
    --health-interval 60s --health-timeout 5s --health-retries 3 --health-start-period 30s \
    --health-on-failure restart \
    -p "$PORT:8080" \
    -v "$DATA_DIR:/data:Z" \
    -v "$CLI_DIR:/cli:Z" \
    "$NAME"

for _ in $(seq 1 30); do
    if curl -fs "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
        echo "the remote tracker is up on port $PORT; keys go in $DATA_DIR/keys.txt, backup plans in $DATA_DIR/backups.txt"
        exit 0
    fi
    sleep 1
done
echo "install.sh: the server did not answer; see: podman logs $NAME" >&2
exit 1
