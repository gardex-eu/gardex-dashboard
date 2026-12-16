#!/usr/bin/env bash
# Povezivanje jednog WooCommerce sajta sa REFRIGERANT PRO dashboardom. Ključevi se ne vide na ekranu.
# Pokretanje:  bash /opt/gardex-dashboard/deploy/rp-woo-key.sh   (ponovite za svaki sajt)
set -euo pipefail
cd /opt/gardex-dashboard
RP="docker compose -f docker-compose.rp.yml --env-file .env.rp"
echo "Sajtovi koji su već povezani:"; $RP exec -T rp node server/rp-sites.js list || true; echo
echo "Kod sajta: si, de, at, it, es (glavni sajt: com)"
read -rp "1/5 Kod sajta: " KOD
read -rp "2/5 Naziv (npr. RefrigerantPro Deutschland): " NAZIV
read -rp "3/5 Adresa sajta (npr. https://refrigerantpro.com/de): " URL
ask() { local v=""; while [ -z "$v" ]; do read -rsp "$2: " v; echo; v="$(printf '%s' "$v" | tr -d '\r[:space:]')"; done; printf -v "$1" '%s' "$v"; }
echo "Ključeve nalepite desnim klikom i pritisnite Enter. Tekst se ne vidi – to je u redu."
ask CK "4/5 Consumer key (ck_…)"
ask CS "5/5 Consumer secret (cs_…)"
esc(){ printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
printf '{"kod":"%s","naziv":"%s","url":"%s","key":"%s","secret":"%s"}' "$(esc "$KOD")" "$(esc "$NAZIV")" "$(esc "$URL")" "$(esc "$CK")" "$(esc "$CS")" | $RP exec -T rp node server/rp-sites.js add
