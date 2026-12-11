#!/bin/sh
# Container entrypoint: gets the data directory ready, then replaces itself with the server so
# the server receives the stop signal from `docker stop` directly.
set -eu

# `node:sqlite` still prints an ExperimentalWarning on Node 24; the script uses it on purpose.
node --disable-warning=ExperimentalWarning /app/docker/prepare-data.mjs

exec "$@"
