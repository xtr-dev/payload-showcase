#!/usr/bin/env bash
# Starts a second production server for the Playwright suite, with the demo account picker
# switched off (DEMO_LOGIN_PICKER=false) and the admin's password taken from ADMIN_PASSWORD, on
# E2E_PLAIN_PORT (default 3101).
#
# The variable is read by the running server, so testing the switch takes a server of its own.
# This one reuses the build and serves the copy of the seeded database that
# scripts/e2e-server.sh left in .e2e/plain/, so nothing it does reaches the tests on the main
# server. Start it after that script: Playwright does (see playwright.config.ts).
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f .next/BUILD_ID || ! -f .e2e/plain/kiln-e2e.db ]]; then
  echo "No build or no database copy yet: scripts/e2e-server.sh has to run first." >&2
  exit 1
fi

export DATABASE_URL="file:./.e2e/plain/kiln-e2e.db"
export MEDIA_DIR="./.e2e/plain/media"
export PAYLOAD_SECRET="${PAYLOAD_SECRET:-e2e-secret-not-for-production}"
export SEED_ON_INIT=false
export SQLITE_SYNCHRONOUS=NORMAL
# Only pages are requested from this server, so it has no mail or workflows to process.
export DISABLE_JOBS_AUTORUN=true
export DEMO_LOGIN_PICKER=false
# The admin gets a password of its own here, for the test that the public one stops working.
export ADMIN_PASSWORD="e2e-private-admin-password"

exec pnpm start --port "${E2E_PLAIN_PORT:-3101}"
