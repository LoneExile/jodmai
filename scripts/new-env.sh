#!/bin/sh
# Writes .env for a first start: two new secrets and a setup code. It never overwrites one.
set -eu
cd -- "$(dirname -- "$0")/.."

command -v openssl >/dev/null 2>&1 || {
  echo 'openssl is needed and was not found. Nothing was written.' >&2
  exit 1
}
if [ -e .env ]; then
  echo '.env is already there and was left as it is.' >&2
  echo 'To start over, losing what Jodmai holds: docker compose down --volumes && rm .env' >&2
  exit 1
fi

app_key=$(openssl rand -base64 32)
password=$(openssl rand -hex 24)
code=$(openssl rand -hex 6)
# Readable by you alone; noclobber, should the file appear in the meantime.
(
  umask 077
  set -C
  printf 'APP_KEY=%s\nPOSTGRES_PASSWORD=%s\nSETUP_CODE=%s\n' "$app_key" "$password" "$code" >.env
)
echo "Wrote .env. Your setup code: $code"
