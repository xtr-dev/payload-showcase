#!/usr/bin/env bash
# Starts the production server that the Playwright suite runs against.
#
# 1. Resets and seeds an isolated SQLite database in .e2e/ (schema is pushed by the seed run,
#    which runs in development mode; `next start` then connects to the ready database).
# 2. Builds the app unless E2E_SKIP_BUILD=1 and a build already exists (CI builds in its own step).
# 3. Runs `next start` on E2E_PORT (default 3100).
#
# The seeded database is also copied to .e2e/plain/ for scripts/e2e-plain-server.sh, which serves
# the same build with the demo account picker switched off.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${E2E_PORT:-3100}"
export DATABASE_URL="file:./.e2e/kiln-e2e.db"
export MEDIA_DIR="./.e2e/media"
export PAYLOAD_SECRET="${PAYLOAD_SECRET:-e2e-secret-not-for-production}"
export SEED_ON_INIT=false
# The e2e database is thrown away after the run, so it does not need to survive a power cut.
# Without a disk sync on every write the server answers at the same speed whatever else is
# using the disk; with one, a busy disk has stalled all requests for seconds at a time.
export SQLITE_SYNCHRONOUS=NORMAL
# `next start` runs in production mode, where the site makes up a random kiln alert webhook
# secret on every start unless one is set, and the automation plugin stores the hash of whatever
# secret the server starts with. The e2e suite calls the webhook with this same default.
export AUTOMATION_WEBHOOK_SECRET="${AUTOMATION_WEBHOOK_SECRET:-kiln-dev-webhook-secret-change-me}"

rm -rf .e2e
mkdir -p .e2e
NODE_ENV=development pnpm seed
# Copied before the server below opens the database. The seed process has exited, so the files
# are complete; a write-ahead log, if one was left behind, is copied with the database.
mkdir -p .e2e/plain
cp .e2e/kiln-e2e.db* .e2e/plain/

if [[ "${E2E_SKIP_BUILD:-0}" != "1" || ! -f .next/BUILD_ID ]]; then
  pnpm build
fi

exec pnpm start --port "$PORT"
