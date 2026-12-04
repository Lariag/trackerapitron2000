#!/bin/sh
# Updates the remote tracker's server: pulls this repository and the tracker in the cli folder, then reinstalls
# (rebuilds the image and restarts the container). The data folder is never touched; a database made by an older
# tracker is brought up to date by the tracker itself the first time a command opens it.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/server.env"
git -C "$here/../.." pull --ff-only
git -C "$CLI_DIR" pull --ff-only
exec sh "$here/install.sh"  # by sh: it works whatever the file's mode on the server
