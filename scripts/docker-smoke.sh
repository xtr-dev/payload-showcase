#!/usr/bin/env bash
# Smoke test for the Docker image: starts a container on an empty volume and checks that the site
# answers. CI runs it on every build, and before an image is published (.github/workflows/docker.yml).
#
# It fails when
# - the container runs as root,
# - the health check (GET /api/health, which queries the database) does not pass within two minutes,
# - the homepage, /shop or /admin answers with anything but a 2xx or 3xx status,
# - a restart on the same volume does not keep the database,
# - the container's log contains an error.
#
# Usage: bash scripts/docker-smoke.sh <image> [host port, default 3000]
set -euo pipefail

IMAGE="${1:?Usage: bash scripts/docker-smoke.sh <image> [host port]}"
PORT="${2:-3000}"
BASE_URL="http://127.0.0.1:$PORT"
# The process id keeps two runs on one machine from sharing a container or a volume.
NAME="kiln-smoke-$$"
VOLUME="kiln-smoke-data-$$"

cleanup() {
  docker rm --force "$NAME" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "FAILED: $1" >&2
  echo "--- container log ---" >&2
  docker logs "$NAME" >&2 2>&1 || true
  exit 1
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

# A second start must find the database from the first one and keep it.
docker restart "$NAME" >/dev/null
wait_until_healthy
docker logs "$NAME" 2>&1 | grep --quiet 'Keeping the database' ||
  fail "the restart did not keep the database on the volume"
echo "Healthy after a restart, database kept."

# Payload logs failures at level ERROR, Next.js marks a failed request with "⨯", and
# docker/prepare-data.mjs prefixes its own with "ERROR:".
if docker logs "$NAME" 2>&1 | grep --extended-regexp 'ERROR|FATAL|⨯|Error:'; then
  fail "the container log contains the error lines above"
fi

docker stop "$NAME" >/dev/null
echo "Smoke test passed: $IMAGE (uid $uid)"
