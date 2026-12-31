#!/bin/sh
# The way of a new user with the compose.yml of this repository, for CI or by hand: builds the image, starts it, sets the
# first password with the setup code, backs up, loses all data, restores the backup and logs in again. Runs under its own
# names on 127.0.0.1:18199, so an installed WealthView is not touched, and removes everything at the end.
set -eu

cd "$(dirname "$0")/.."
work="$(mktemp -d)"
name="wealthview-smoke-$$"
address=http://127.0.0.1:18199
password="a password for the smoke test"
compose="docker compose -p $name -f compose.yml -f $work/override.yml"
cleanup() {
  [ -n "${passed:-}" ] || $compose logs --tail 20 >&2 || true
  $compose down --volumes >/dev/null 2>&1 || true
  docker rmi "$name" >/dev/null 2>&1 || true
  rm -rf "$work" || true
}
trap cleanup EXIT

cat > "$work/override.yml" <<YAML
services:
  wealthview:
    image: $name
    container_name: $name
    ports: !override
      - "127.0.0.1:18199:8080"
volumes:
  data:
    name: $name
YAML

post() { curl -fsS -H 'content-type: application/json' -d "$2" "$address$1"; }

docker build -f docker/Dockerfile -t "$name" .
$compose up -d --wait --wait-timeout 120
curl -fsS "$address/api/health"

code="$(docker exec "$name" wv setup-code)"
post /api/auth/setup "{\"code\":\"$code\",\"password\":\"$password\"}"

backup="$(docker exec "$name" wv backup | sed -n 's/^Backup written: //p')"
[ -n "$backup" ] || { echo "wv backup did not name a file" >&2; exit 1; }
docker exec "$name" wv check-backup "$backup"
docker cp "$name:$backup" "$work/backup.db"
docker exec "$name" cat /data/master.key > "$work/master.key"

# A new machine: nothing is left but the backup and the key.
$compose down --volumes
$compose run --rm -T wealthview sh -c 'umask 077; cat > /data/master.key' < "$work/master.key"
$compose run --rm -T wealthview wv restore - < "$work/backup.db"
$compose up -d --wait --wait-timeout 120
post /api/auth/login "{\"password\":\"$password\"}"
passed=1
echo
echo "Smoke test passed"
