#!/usr/bin/env bash
# Starts a throwaway PostgreSQL for development and tests, and prints its admin URL.
# Usage: scripts/pg-local.sh [start|stop]   State lives in $A2A_PG_DIR (default .pg/).
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${A2A_PG_DIR:-/tmp/a2a-pg-$(id -u)}"; port="${A2A_PG_PORT:-54329}"
bin="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)"; bin="${bin:-$(dirname "$(command -v postgres)")}"
as=(); if [ "$(id -u)" = 0 ]; then as=(setpriv --reuid=postgres --regid=postgres --clear-groups env HOME=/tmp); fi
case "${1:-start}" in
  stop) "${as[@]}" "$bin/pg_ctl" -D "$dir" -m fast stop >&2 || true ;;
  start)
    if [ ! -f "$dir/PG_VERSION" ]; then
      mkdir -p "$dir"; [ "$(id -u)" = 0 ] && chown postgres "$dir"; chmod 700 "$dir"
      (cd /tmp && "${as[@]}" "$bin/initdb" -D "$dir" -U postgres --auth=trust -E UTF8 --locale=C >/dev/null)
    fi
    (cd /tmp && "${as[@]}" "$bin/pg_ctl" -D "$dir" status >/dev/null 2>&1) || \
      (cd /tmp && "${as[@]}" "$bin/pg_ctl" -D "$dir" -w -l "$dir/log" -o "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories= -c fsync=off -c max_connections=300" start >/dev/null)
    echo "postgresql://postgres@127.0.0.1:$port/postgres" ;;
esac
