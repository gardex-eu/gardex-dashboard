#!/usr/bin/env bash
# Upis Minimax API podataka za GARDEX (RENE GROUP) u .env (ništa se ne prikazuje na ekranu).
# Pokretanje na serveru:  bash /opt/gardex-dashboard/deploy/minimax-gardex.sh
set -euo pipefail
cd /opt/gardex-dashboard
F=.env; [ -f "$F" ] || { echo "Nema $F"; exit 1; }
ask() { local v=""; while [ -z "$v" ]; do read -rsp "$2: " v; echo; v="$(printf '%s' "$v" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"; done; printf -v "$1" '%s' "$v"; }
echo "Kucajte (ili nalepite desnim klikom) i pritisnite Enter. Tekst se ne vidi – to je u redu."
ask ID   "1/4 Identifikacijska koda (iz mejla Minimaxa)"
ask SEC  "2/4 Geslo (iz mejla Minimaxa)"
ask USR  "3/4 API uporabniško ime (Minimax → Moj profil)"
ask PWD_ "4/4 API geslo (Minimax → Moj profil)"
tmp=$(mktemp); grep -v -E '^(MX_CLIENT_ID|MX_CLIENT_SECRET|MX_USERNAME|MX_PASSWORD|MX_ORG_MATCH)=' "$F" > "$tmp" || true
{ cat "$tmp"; printf 'MX_CLIENT_ID=%s\nMX_CLIENT_SECRET=%s\nMX_USERNAME=%s\nMX_PASSWORD=%s\nMX_ORG_MATCH=rene|gardex\n' "$ID" "$SEC" "$USR" "$PWD_"; } > "$F"
rm -f "$tmp"; chmod 600 "$F"
echo "Upisano (dužine: ${#ID}, ${#SEC}, ${#USR}, ${#PWD_} znakova). Restartujem Gardex…"
docker compose up -d >/dev/null 2>&1 && echo "Gotovo. Otvorite: https://app.77-216-144-204.sslip.io/api/minimax/test"
