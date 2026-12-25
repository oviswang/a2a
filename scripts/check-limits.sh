#!/usr/bin/env bash
# Is TRUST_PROXY_HOPS right for the proxies in front of the service?   bash scripts/check-limits.sh [https://api.a2a.fun]
# Sends 140 requests over one connection, so from one address, each claiming to come from a different one. The limit is
# 120 a minute per address. Then it asks once more over new connections, which must not be refused unless the callers'
# addresses are the same. Run it where separate connections leave from different addresses, or repeat the last step by hand
# from another network (see docs/deploy.md).
set -euo pipefail
url="${1:-https://api.a2a.fun}/oauth/jwks"
codes=$(for i in $(seq 1 140); do
  [ "$i" = 1 ] || echo next
  printf 'url = "%s"\nheader = "X-Forwarded-For: 198.18.0.%s"\noutput = /dev/null\nsilent\nmax-time = 20\nwrite-out = "%%{http_code} %%{num_connects}\\n"\n' "$url" "$i"
done | curl -K -)
count() { grep -c "$1" <<<"$codes" || true; }
ok=$(count '^200'); refused=$(count '^429'); opened=$(awk '{n+=$2} END {print n}' <<<"$codes")
others=$(for _ in 1 2 3 4 5 6; do curl -s -m 10 -o /dev/null -w '%{http_code} ' "$url"; done)
echo "同一连接：200 × $ok，429 × $refused（用了 $opened 个连接）；随后的新连接：$others"
