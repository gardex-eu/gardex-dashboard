#!/usr/bin/env bash
# Kopira Google OAuth pristup (isti Google Cloud projekat kao PLANET GLOBAL) u Gardex .env i restartuje Gardex.
# Pokretanje:  bash /opt/gardex-dashboard/deploy/google-gardex.sh
set -euo pipefail
cd /opt/gardex-dashboard
[ -f .env.pg ] || { echo "Nema .env.pg"; exit 1; }
ID=$(grep '^GOOGLE_CLIENT_ID=' .env.pg | cut -d= -f2-); SEC=$(grep '^GOOGLE_CLIENT_SECRET=' .env.pg | cut -d= -f2-)
[ -n "$ID" ] && [ -n "$SEC" ] || { echo "U .env.pg nema GOOGLE_CLIENT_ID/SECRET."; exit 1; }
t=$(mktemp); grep -v -E '^(GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|GMAIL_ADDRESS)=' .env > "$t" || true
{ cat "$t"; printf 'GOOGLE_CLIENT_ID=%s\nGOOGLE_CLIENT_SECRET=%s\nGMAIL_ADDRESS=gardex@rene-group.com\n' "$ID" "$SEC"; } > .env; rm -f "$t"; chmod 600 .env
docker compose up -d >/dev/null 2>&1
echo "Gotovo. Google Client ID (za Google Cloud): $ID"
echo "U Google Cloud → APIs & Services → Credentials → taj OAuth klijent → Authorized redirect URIs dodajte:"
echo "  https://$(grep '^DASHBOARD_DOMAIN=' .env | cut -d= -f2-)/oauth/google"
