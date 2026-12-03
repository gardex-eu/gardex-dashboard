#!/usr/bin/env bash
# Upis WooCommerce REST API ključeva (gardex.eu) za Gardex dashboard. Ništa se ne prikazuje na ekranu.
# Pokretanje:  bash /opt/gardex-dashboard/deploy/woo-key.sh
set -euo pipefail
cd /opt/gardex-dashboard
ask() { local v=""; while [ -z "$v" ]; do read -rsp "$2: " v; echo; v="$(printf '%s' "$v" | tr -d '\r[:space:]')"; done; printf -v "$1" '%s' "$v"; }
echo "Nalepite desnim klikom i pritisnite Enter. Tekst se ne vidi – to je u redu."
ask CK "1/2 Consumer key (ck_…)"
ask CS "2/2 Consumer secret (cs_…)"
case "$CK" in ck_*) ;; *) echo "Consumer key treba da počinje sa ck_. Ništa nije upisano."; exit 1;; esac
case "$CS" in cs_*) ;; *) echo "Consumer secret treba da počinje sa cs_. Ništa nije upisano."; exit 1;; esac
t=$(mktemp); grep -v -E '^(WOO_URL|WOO_KEY|WOO_SECRET)=' .env > "$t" || true
{ cat "$t"; printf 'WOO_URL=https://gardex.eu\nWOO_KEY=%s\nWOO_SECRET=%s\n' "$CK" "$CS"; } > .env; rm -f "$t"; chmod 600 .env
echo "Upisano (${#CK} i ${#CS} znakova). Restartujem Gardex…"
docker compose up -d >/dev/null 2>&1 && echo "Gotovo. Otvorite: https://app.77-216-144-204.sslip.io/api/woo/test"
