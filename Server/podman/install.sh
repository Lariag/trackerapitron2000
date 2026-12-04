#!/bin/sh
# Installs (or reinstalls) the remote tracker's server with podman, from this repository's checkout:
#   1. reads server.env (next to this script; copy server.env.example and fill it in first),
#   2. makes the data folder (with an empty keys.txt) and clones the tracker into the cli folder when missing,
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
[ -f "$DATA_DIR/keys.txt" ] || : > "$DATA_DIR/keys.txt"
chmod 600 "$DATA_DIR/keys.txt"
if [ ! -f "$CLI_DIR/Tracker/track.py" ]; then
    git clone "$TRACKER_REPO" "$CLI_DIR"
fi

podman build -f "$here/Containerfile" -t "$NAME" "$repo"
podman rm -f "$NAME" >/dev/null 2>&1 || true
# :Z relabels the folders for SELinux hosts; harmless elsewhere.
podman run -d --name "$NAME" --restart=always \
    -p "$PORT:8080" \
    -v "$DATA_DIR:/data:Z" \
    -v "$CLI_DIR:/cli:Z" \
    "$NAME"

for _ in $(seq 1 30); do
    if curl -fs "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
        echo "the remote tracker is up on port $PORT; keys go in $DATA_DIR/keys.txt (one 'key project name' per line)"
        exit 0
    fi
    sleep 1
done
echo "install.sh: the server did not answer; see: podman logs $NAME" >&2
exit 1
