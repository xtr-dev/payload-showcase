#!/usr/bin/env bash
# Smoke test for the Docker image: starts a container on an empty volume and checks that the site
# answers, then starts a second one whose demo data is 30 days old and checks that its calendar
# starts today all the same. CI runs it on every build, and before an image is published
# (.github/workflows/docker.yml).
#
# It fails when
# - the container runs as root,
# - the health check (GET /api/health, which queries the database) does not pass within two minutes,
# - the homepage, /shop or /admin answers with anything but a 2xx or 3xx status,
# - the footer does not show the version the image was built with (EXPECT_VERSION), or shows a
#   version although the image was built without one,
# - a member's invoice PDF does not download as a PDF,
# - a restart on the same volume does not keep the database,
# - the container's log contains an error,
# - a start on a volume with an empty table that the site does not use stops, or keeps the table,
# - the first start does not warn that the admin login is public,
# - a start with ADMIN_PASSWORD leaves the public admin password working, does not accept the new
#   one, shows the admin's login on /login or /admin/login, or writes the password to the log,
# - a start with NEXT_PUBLIC_SERVER_URL leaves a link to http://localhost:3000 in the seeded mail
#   or in the email template that /showcase renders, or in the curl example for the kiln alert
#   webhook on that page,
# - a container without a site address sets a Secure cookie or sends Strict-Transport-Security,
#   or one whose NEXT_PUBLIC_SERVER_URL is https sets the visitor or login cookie without Secure
#   or sends another Strict-Transport-Security than max-age=86400,
# - the read-only viewer cannot sign in, or can change a workshop,
# - demo data that was seeded 30 days ago is installed with its first workshop session in the
#   past, or the workshop's page does not list that session,
# - that 30 days old data is installed with its experiment history outside the last 30 days, so
#   the experiment results page of the admin panel would show experiments that ended a month ago,
# - a restart moves the dates of the installed data again.
#
# Usage: [EXPECT_VERSION=1.2.3] bash scripts/docker-smoke.sh <image> [host port, default 3000]
#
# EXPECT_VERSION is the value of the build argument KILN_VERSION the image was built with. Leave
# it out for an image that was built without the argument.
set -euo pipefail

IMAGE="${1:?Usage: bash scripts/docker-smoke.sh <image> [host port]}"
PORT="${2:-3000}"
BASE_URL="http://127.0.0.1:$PORT"
# The process id keeps two runs on one machine from sharing a container or a volume.
FRESH="kiln-smoke-$$"
AGED="kiln-smoke-aged-$$"
PRIVATE="kiln-smoke-private-$$"
# The public address the second container is told it has. Nothing is requested from it.
SITE_URL="https://kiln-smoke.example"
# The container that wait_until_healthy and fail look at.
NAME="$FRESH"
VOLUME="kiln-smoke-data-$$"
EXPECT_VERSION="${EXPECT_VERSION:-dev}"
AGED_VOLUME="kiln-smoke-aged-data-$$"
AGED_SEED_VOLUME="kiln-smoke-aged-seed-$$"

cleanup() {
  docker rm --force "$FRESH" "$AGED" "$PRIVATE" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" "$AGED_VOLUME" "$AGED_SEED_VOLUME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "FAILED: $1" >&2
  echo "--- container log ---" >&2
  docker logs "$NAME" >&2 2>&1 || true
  exit 1
}

# Prints the container's whole log. The checks below search it as `grep ... <<<"$(container_log)"`
# and not through a pipe: `grep --quiet` stops reading at the first match, and with `pipefail` a
# `docker logs` that is still writing then fails the pipeline although the line was found.
container_log() {
  docker logs "$NAME" 2>&1
}

# Prints the response headers of a GET of the given path.
response_headers() {
  curl --silent --output /dev/null --max-time 60 --dump-header - "$BASE_URL$1"
}

# Prints the response headers of a login with the given email and password.
login_headers() {
  curl --silent --output /dev/null --max-time 60 --dump-header - \
    --header 'Content-Type: application/json' \
    --data "{\"email\":\"$1\",\"password\":\"$2\"}" "$BASE_URL/api/users/login"
}

# Waits until Docker reports the image's HEALTHCHECK as passing.
wait_until_healthy() {
  local status=""
  for _ in $(seq 1 60); do
    status="$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$NAME")"
    case "$status" in
      "running healthy") return 0 ;;
      exited*) fail "the container stopped while starting" ;;
    esac
    sleep 2
  done
  fail "the health check did not pass within two minutes (last state: $status)"
}

docker volume create "$VOLUME" >/dev/null
# The secret is made up for this run; the image itself contains none.
docker run --detach --name "$NAME" \
  --publish "127.0.0.1:$PORT:3000" \
  --volume "$VOLUME:/data" \
  --env PAYLOAD_SECRET="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" \
  --health-interval 2s \
  "$IMAGE" >/dev/null

wait_until_healthy
echo "Healthy after the first start."

uid="$(docker exec "$NAME" id -u)"
[[ "$uid" != "0" ]] || fail "the server runs as root"

for path in / /shop /admin; do
  status="$(curl --silent --output /dev/null --max-time 60 --write-out '%{http_code}' "$BASE_URL$path")"
  echo "GET $path -> $status"
  [[ "$status" =~ ^[23][0-9][0-9]$ ]] || fail "GET $path answered $status"
done

# This container has no site address, so the site counts as served over http: its cookies are
# not Secure and it sends no Strict-Transport-Security header. A browser on http://localhost
# would otherwise be told to keep its cookies to https.
headers="$(response_headers /)"
grep --quiet --ignore-case '^set-cookie: kiln_vid=.*HttpOnly' <<<"$headers" ||
  fail "GET / sets no httpOnly visitor cookie"
if grep --ignore-case '^set-cookie:' <<<"$headers" | grep --quiet --ignore-case 'secure'; then
  fail "the visitor cookie is Secure without a site address"
fi
if grep --quiet --ignore-case '^strict-transport-security:' <<<"$headers"; then
  fail "GET / sends Strict-Transport-Security without a site address"
fi
if grep --ignore-case '^set-cookie: payload-token=' <<<"$(login_headers viewer@kiln.test kiln-viewer)" |
  grep --quiet --ignore-case 'secure'; then
  fail "the login cookie is Secure without a site address"
fi
echo "No site address: cookies without Secure, no Strict-Transport-Security."

# The footer names the version the image was built from and links it to its page on GitHub. An
# image built without a version says "Unreleased build" and links to no release.
page="$(curl --silent --fail --max-time 60 "$BASE_URL/")" || fail "GET / failed"
grep --quiet --fixed-strings "data-version=\"$EXPECT_VERSION\"" <<<"$page" ||
  fail "the footer does not show version $EXPECT_VERSION: $(grep --only-matching 'data-version="[^"]*"' <<<"$page" || echo 'no version at all')"
if [[ "$EXPECT_VERSION" == "dev" ]]; then
  grep --quiet 'Unreleased build' <<<"$page" || fail "the footer does not say 'Unreleased build'"
  if grep --quiet 'payload-showcase/releases/tag/' <<<"$page"; then
    fail "the footer links to a release although the image was built without a version"
  fi
else
  grep --quiet --fixed-strings "payload-showcase/releases/tag/v$EXPECT_VERSION\"" <<<"$page" ||
    fail "the footer does not link to the release page of v$EXPECT_VERSION"
  grep --quiet --fixed-strings ">Version $EXPECT_VERSION<" <<<"$page" ||
    fail "the footer does not read 'Version $EXPECT_VERSION'"
fi
echo "Footer version: $EXPECT_VERSION"

# The billing plugin renders invoice PDFs with pdfmake, which it imports past the bundler, so the
# standalone build only has pdfmake and its fonts through the billing plugin's pdfmake entry
# (src/payload.config.ts) and the tracing settings in next.config.ts.
# A member downloads the PDF of one of their seeded invoices, as "Download PDF" in My studio does.
member_token="$(curl --silent --max-time 60 --header 'Content-Type: application/json' \
  --data '{"email":"mara@kiln.test","password":"kiln-member"}' "$BASE_URL/api/users/login" |
  sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[[ -n "$member_token" ]] || fail "the member could not sign in"
invoice_id="$(curl --silent --fail --max-time 60 --header "Authorization: JWT $member_token" \
  "$BASE_URL/api/invoices?limit=1&depth=0" | sed -n 's/^{"docs":\[{"id":\([0-9]*\).*/\1/p')"
[[ -n "$invoice_id" ]] || fail "the member has no invoice to download"
pdf_file="$(mktemp)"
status="$(curl --silent --max-time 60 --output "$pdf_file" --write-out '%{http_code} %{content_type}' \
  --cookie "payload-token=$member_token" "$BASE_URL/api/invoices/$invoice_id/pdf?download=1")"
pdf_start="$(head -c 5 "$pdf_file")"
pdf_size="$(wc -c <"$pdf_file")"
[[ "$status" == "200 application/pdf" && "$pdf_start" == "%PDF-" ]] ||
  fail "the PDF of invoice $invoice_id answered '$status': $(head -c 300 "$pdf_file")"
rm -f "$pdf_file"
echo "GET /api/invoices/$invoice_id/pdf -> a PDF of $pdf_size bytes"

# A second start must find the database from the first one and keep it.
docker restart "$NAME" >/dev/null
wait_until_healthy
grep --quiet 'Keeping the database' <<<"$(container_log)" ||
  fail "the restart did not keep the database on the volume"
echo "Healthy after a restart, database kept."

# Payload logs failures at level ERROR, Next.js marks a failed request with "⨯", and
# docker/prepare-data.mjs prefixes its own with "ERROR:".
if grep --extended-regexp 'ERROR|FATAL|⨯|Error:' <<<"$(container_log)"; then
  fail "the container log contains the error lines above"
fi

grep --quiet 'The admin login is public' <<<"$(container_log)" ||
  fail "the log does not warn that the admin login is public"

docker stop "$NAME" >/dev/null

# What a plugin upgrade leaves on a kept volume when it stops using a table: the table, empty,
# with its index. The container that starts on this volume next has to drop it and start.
docker run --rm --entrypoint node --volume "$VOLUME:/data" "$IMAGE" \
  --disable-warning=ExperimentalWarning --input-type=module --eval '
    import { DatabaseSync } from "node:sqlite"
    const db = new DatabaseSync("/data/kiln.db")
    db.exec("CREATE TABLE kiln_smoke_unused_rels (id integer PRIMARY KEY, path text NOT NULL)")
    db.exec("CREATE INDEX kiln_smoke_unused_rels_path_idx ON kiln_smoke_unused_rels (path)")
    db.close()
  ' || fail "could not add an unused table to the database on the volume"

# --- The admin's password from ADMIN_PASSWORD, and a public address ------------------------------
# On the volume of the container above, whose admin has the public password from the README and
# whose mail was installed without a site address.
NAME="$PRIVATE"
admin_password="$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')"
docker run --detach --name "$NAME" \
  --publish "127.0.0.1:$PORT:3000" \
  --volume "$VOLUME:/data" \
  --env PAYLOAD_SECRET="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" \
  --env ADMIN_PASSWORD="$admin_password" \
  --env NEXT_PUBLIC_SERVER_URL="$SITE_URL" \
  --health-interval 2s \
  "$IMAGE" >/dev/null
wait_until_healthy
grep --quiet 'held no row: table kiln_smoke_unused_rels' <<<"$(container_log)" ||
  fail "the start did not drop the empty table that the site does not use"
grep --quiet 'Keeping the database' <<<"$(container_log)" ||
  fail "the start on a volume with an unused empty table did not keep the database"
echo "Unused empty table on the volume: dropped, database kept."

# Prints the status of a login with the given email and password.
login_status() {
  curl --silent --output /dev/null --max-time 60 --write-out '%{http_code}' \
    --header 'Content-Type: application/json' \
    --data "{\"email\":\"$1\",\"password\":\"$2\"}" "$BASE_URL/api/users/login"
}

status="$(login_status admin@kiln.test kiln-admin)"
[[ "$status" == "401" ]] || fail "the public admin password answered $status with ADMIN_PASSWORD set"
status="$(login_status admin@kiln.test "$admin_password")"
[[ "$status" == "200" ]] || fail "the password from ADMIN_PASSWORD answered $status"
for path in /login /admin/login; do
  page="$(curl --silent --fail --max-time 60 "$BASE_URL$path")" || fail "GET $path failed"
  grep --quiet 'kiln-viewer' <<<"$page" || fail "$path does not offer the viewer's login"
  if grep --quiet 'kiln-admin' <<<"$page"; then
    fail "$path shows the admin's login with ADMIN_PASSWORD set"
  fi
done

viewer_token="$(curl --silent --max-time 60 --header 'Content-Type: application/json' \
  --data '{"email":"viewer@kiln.test","password":"kiln-viewer"}' "$BASE_URL/api/users/login" |
  sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[[ -n "$viewer_token" ]] || fail "the viewer could not sign in"

# The site address of this container is https, so every cookie is Secure and the pages of the
# site and of the admin panel send Strict-Transport-Security for this host only. The image was
# built without the address: both are decided when the container starts.
headers="$(response_headers /)"
grep --ignore-case '^set-cookie: kiln_vid=' <<<"$headers" | grep --quiet --ignore-case '; *secure' ||
  fail "the visitor cookie is not Secure on an https site"
for path in / /admin/login; do
  hsts="$(response_headers "$path" | tr -d '\r' |
    sed -n 's/^[Ss]trict-[Tt]ransport-[Ss]ecurity: *//p')"
  [[ "$hsts" == "max-age=86400" ]] ||
    fail "GET $path sends Strict-Transport-Security '$hsts' on an https site, not 'max-age=86400'"
done
login_cookie="$(grep --ignore-case '^set-cookie: payload-token=' \
  <<<"$(login_headers viewer@kiln.test kiln-viewer)" || true)"
grep --quiet --ignore-case '; *secure' <<<"$login_cookie" ||
  fail "the login cookie is not Secure on an https site"
grep --quiet --ignore-case 'HttpOnly' <<<"$login_cookie" ||
  fail "the login cookie is not httpOnly"
grep --quiet --ignore-case 'SameSite=Lax' <<<"$login_cookie" ||
  fail "the login cookie is not SameSite=Lax"
echo "https site address: Secure cookies and Strict-Transport-Security: max-age=86400."

# The image seeded its mail without a site address, so the links in it were written for
# http://localhost:3000. This container has an address: the template that /showcase renders for
# everyone and the seeded mail (which the viewer reads) must link to it.
page="$(curl --silent --fail --max-time 60 "$BASE_URL/showcase")" || fail "GET /showcase failed"
grep --quiet --fixed-strings "$SITE_URL/account" <<<"$page" ||
  fail "the email template on /showcase does not link to $SITE_URL"
if grep --quiet --fixed-strings 'http://localhost:3000/account' <<<"$page"; then
  fail "the email template on /showcase links to http://localhost:3000 with NEXT_PUBLIC_SERVER_URL set"
fi
# The curl command for the kiln alert webhook on the same page is there to be copied, so it has
# to call this site too. (HTML writes the slashes of a URL as they are.)
grep --quiet --fixed-strings "curl -X POST $SITE_URL/api/automation/webhooks/kiln-alert" <<<"$page" ||
  fail "the curl example on /showcase does not call $SITE_URL"
for collection in emails mail-outbox email-templates; do
  docs="$(curl --silent --fail --max-time 60 --header "Authorization: JWT $viewer_token" \
    "$BASE_URL/api/$collection?limit=100&depth=0")" || fail "GET /api/$collection failed"
  grep --quiet --fixed-strings "$SITE_URL" <<<"$docs" ||
    fail "nothing in $collection links to $SITE_URL"
  if grep --quiet --fixed-strings 'http://localhost:3000' <<<"$docs"; then
    fail "$collection still links to http://localhost:3000 with NEXT_PUBLIC_SERVER_URL set"
  fi
done
echo "NEXT_PUBLIC_SERVER_URL: the seeded mail and templates link to $SITE_URL."
status="$(curl --silent --output /dev/null --max-time 60 --write-out '%{http_code}' \
  --header "Authorization: JWT $viewer_token" "$BASE_URL/api/workshops?limit=1")"
[[ "$status" == "200" ]] || fail "the viewer's read of the workshops answered $status"
status="$(curl --silent --output /dev/null --max-time 60 --write-out '%{http_code}' \
  --request PATCH --header "Authorization: JWT $viewer_token" \
  --header 'Content-Type: application/json' --data '{"title":"Changed"}' \
  "$BASE_URL/api/workshops/1")"
[[ "$status" == "403" ]] || fail "the viewer's change of a workshop answered $status"

if grep --quiet --fixed-strings "$admin_password" <<<"$(container_log)"; then
  fail "the container log contains the value of ADMIN_PASSWORD"
fi
if grep --quiet 'The admin login is public' <<<"$(container_log)"; then
  fail "the log warns about a public admin login with ADMIN_PASSWORD set"
fi
echo "ADMIN_PASSWORD: public admin password refused, the set one works, the viewer cannot write."
docker stop "$NAME" >/dev/null

# --- Demo data from an image that is 30 days old ------------------------------------------------
# A copy of the image's template with `seeded-at`, every session start and every experiment event
# set 30 days back, which is what a container started 30 days after the build finds. They are
# moved here in SQL and not with docker/shift-dates.mjs, so the check does not rely on the code
# under test.
docker volume create "$AGED_SEED_VOLUME" >/dev/null
docker volume create "$AGED_VOLUME" >/dev/null
docker run --rm --user 0 --entrypoint node --volume "$AGED_SEED_VOLUME:/aged" "$IMAGE" \
  --disable-warning=ExperimentalWarning --input-type=module --eval '
    import fs from "node:fs"
    import { DatabaseSync } from "node:sqlite"
    fs.cpSync("/app/seed", "/aged", { recursive: true })
    const seededAt = new Date(fs.readFileSync("/aged/seeded-at", "utf8").trim())
    fs.writeFileSync("/aged/seeded-at", new Date(seededAt.getTime() - 30 * 86_400_000).toISOString())
    const db = new DatabaseSync("/aged/kiln.db")
    db.prepare("UPDATE sessions SET starts_at = strftime(?, starts_at, ?)")
      .run("%Y-%m-%dT%H:%M:%fZ", "-30 days")
    db.prepare("UPDATE experiment_events SET created_at = strftime(?, created_at, ?)")
      .run("%Y-%m-%dT%H:%M:%fZ", "-30 days")
    const { first } = db.prepare("SELECT min(starts_at) AS first FROM sessions").get()
    db.close()
    if (!(first < new Date().toISOString())) throw new Error(`the aged template starts at ${first}`)
  ' || fail "could not make a 30 days old copy of the demo data"

NAME="$AGED"
docker run --detach --name "$NAME" \
  --publish "127.0.0.1:$PORT:3000" \
  --volume "$AGED_VOLUME:/data" \
  --volume "$AGED_SEED_VOLUME:/aged:ro" \
  --env SEED_DIR=/aged \
  --env PAYLOAD_SECRET="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" \
  --health-interval 2s \
  "$IMAGE" >/dev/null

wait_until_healthy
grep --extended-regexp 'moved its dates 3[01] days forward' <<<"$(container_log)" ||
  fail "the 30 days old demo data was installed without moving its dates"
grep --quiet 'demo data dated from' <<<"$(container_log)" ||
  fail "the log does not say which day the demo data is dated from"

# Prints "<start> <slug>" for the first session of a published workshop, read from the database
# on the volume, and fails when that session has started already.
first_session() {
  docker exec "$NAME" node --disable-warning=ExperimentalWarning --input-type=module --eval '
    import { DatabaseSync } from "node:sqlite"
    const db = new DatabaseSync("/data/kiln.db", { readOnly: true })
    const session = db
      .prepare(
        `SELECT sessions.starts_at AS start, workshops.slug AS slug
         FROM sessions JOIN workshops ON workshops.id = sessions.workshop_id
         WHERE workshops._status = ? AND sessions.status = ?
         ORDER BY sessions.starts_at LIMIT 1`,
      )
      .get("published", "scheduled")
    console.log(`${session.start} ${session.slug}`)
    process.exit(session.start > new Date().toISOString() ? 0 : 1)
  '
}

session="$(first_session)" || fail "the first workshop session is in the past: $session"
starts_at="${session%% *}"
slug="${session#* }"
echo "First session after installing 30 days old demo data: $starts_at ($slug)"
# The workshop's page lists its upcoming sessions, each in a <time datetime="..."> element.
page="$(curl --silent --fail --max-time 60 "$BASE_URL/workshops/$slug")" ||
  fail "GET /workshops/$slug failed"
grep --quiet --ignore-case "datetime=\"$starts_at\"" <<<"$page" ||
  fail "/workshops/$slug does not list the session of $starts_at"
echo "GET /workshops/$slug lists it."

# The seed generates 1,763 visitors for the homepage experiment over the 28 days before the seed
# day (src/seed/experimentEvents.ts). Asked for the last 30 days, the results endpoint counts the
# seeded events for the viewer, so it finds all of them only when their dates moved. The list of
# experiments must then also show the youngest one as five days old, today included (six when midnight UTC
# passed between the build and this run).
viewer_token="$(curl --silent --max-time 60 --header 'Content-Type: application/json' \
  --data '{"email":"viewer@kiln.test","password":"kiln-viewer"}' "$BASE_URL/api/users/login" |
  sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[[ -n "$viewer_token" ]] || fail "the viewer could not sign in to the aged demo data"
results="$(curl --silent --fail --max-time 60 --header "Authorization: JWT $viewer_token" \
  "$BASE_URL/api/experiment-events/results?experiment=home-hero&range=30")" ||
  fail "GET /api/experiment-events/results failed"
grep --quiet --fixed-strings '"totals":{"exposures":1763,"visitors":1763,"conversions":188}' <<<"$results" ||
  fail "the experiment results of the last 30 days do not hold the seeded history: ${results:0:300}"
overview="$(curl --silent --fail --max-time 60 --header "Authorization: JWT $viewer_token" \
  "$BASE_URL/api/experiment-events/results")" ||
  fail "GET /api/experiment-events/results without an experiment failed"
grep --quiet --extended-regexp '"experiment":"gift-card-amounts".{0,600}"daysRunning":[56],' <<<"$overview" ||
  fail "the list of experiments does not show gift-card-amounts as five days old: ${overview:0:300}"
status="$(curl --silent --output /dev/null --max-time 60 --write-out '%{http_code}' \
  --cookie "payload-token=$viewer_token" "$BASE_URL/admin/experiment-results")"
[[ "$status" == "200" ]] || fail "GET /admin/experiment-results answered $status for the viewer"
echo "Experiment results: the seeded history is inside the last 30 days."

docker restart "$NAME" >/dev/null
wait_until_healthy
[[ "$(grep --count 'moved its dates' <<<"$(container_log)")" == "1" ]] ||
  fail "the restart moved the dates of the installed data again"
grep --quiet 'Demo data dated from' <<<"$(container_log)" ||
  fail "the restart does not say which day the demo data is dated from"
[[ "$(first_session)" == "$session" ]] || fail "the restart changed the first session"
echo "Dates unchanged after a restart."

# A warning from docker/prepare-data.mjs here would mean it takes the data for outdated.
if grep --extended-regexp 'ERROR|FATAL|\[data\] WARNING|⨯|Error:' <<<"$(container_log)"; then
  fail "the container log contains the error or warning lines above"
fi

docker stop "$NAME" >/dev/null
echo "Smoke test passed: $IMAGE (uid $uid)"
