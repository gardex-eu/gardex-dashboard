#!/usr/bin/env bash
# Jednokratna instalacija PLANET GLOBAL dashboarda na istom serveru (pored Gardexa i AnythingMCP-a).
# Pokretanje (kao root):  bash /opt/gardex-dashboard/deploy/install-pg.sh
# Uvoz podataka sa claude.ai: pre pokretanja stavi fajl planetglobal-export.json u /opt/gardex-dashboard/data-pg/import.json
set -euo pipefail
cd "$(dirname "$0")/.."
CADDY="${CADDY_CONTAINER:-amcp-caddy}"
DOMAIN="${PG_DOMAIN:-pg.77-216-144-204.sslip.io}"
PG="docker compose -f docker-compose.pg.yml --env-file .env.pg"

say(){ printf '\n\033[1m%s\033[0m\n' "$*"; }
die(){ printf '\n\033[31mGREŠKA: %s\033[0m\n' "$*"; exit 1; }

command -v docker >/dev/null || die "Docker nije instaliran."
docker inspect "$CADDY" >/dev/null 2>&1 || die "Ne nalazim kontejner $CADDY (AnythingMCP Caddy). Proveri: docker ps"

say "1/6  Docker mreža"
NET="$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$CADDY" | awk '{print $1}')"
[ -n "$NET" ] || die "Ne mogu da pronađem mrežu kontejnera $CADDY"
echo "Mreža: $NET"

say "2/6  Podešavanja (.env.pg)"
if [ ! -f .env.pg ]; then
  SECRET="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)"
  cat > .env.pg <<EOT
APP=planetglobal
DB_FILE=planetglobal.db
AMCP_NETWORK=$NET
DASHBOARD_DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
AGENT_MCP_SECRET=$SECRET

# Claude (čitanje naloga, CMR, računa za gorivo, procena km): ključ sa console.anthropic.com → API Keys
ANTHROPIC_API_KEY=
# AI_MODEL=      (prazno = najnoviji Sonnet sa naloga)
# AI_MODEL_QUICK= (prazno = najnoviji Haiku)
# AI_DAILY_LIMIT=300

# Gmail i Google Drive (jedan Google nalog firme): Google Cloud → OAuth client (Web application),
# Authorized redirect URI: https://$DOMAIN/oauth/google
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# Minimax PLANET GLOBAL preko AnythingMCP (MCP Servers → server sa Minimax PG konektorom → API key)
PG_AMCP_URL=
PG_AMCP_API_KEY=
EOT
  chmod 600 .env.pg
  echo ".env.pg napravljen."
else
  echo ".env.pg već postoji – ne diram ga."
fi
mkdir -p data-pg && chown -R 1000:1000 data-pg

say "3/6  HTTPS adresa preko AnythingMCP Caddy-ja"
BLOCK="$DOMAIN {
	encode gzip
	reverse_proxy planetglobal-dashboard:8080
}"
CF="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}' "$CADDY")"
if [ -z "$CF" ] || [ ! -f "$CF" ]; then
  CF_DIR="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy"}}{{.Source}}{{end}}{{end}}' "$CADDY")"
  [ -n "$CF_DIR" ] && CF="$CF_DIR/Caddyfile"
fi
if [ -n "$CF" ] && [ -f "$CF" ]; then
  if grep -q "planetglobal-dashboard:8080" "$CF"; then echo "Caddyfile već ima PLANET GLOBAL ($CF)."
  else cp "$CF" "$CF.bak-$(date +%Y%m%d%H%M%S)"; printf '\n# PLANET GLOBAL dashboard (dodao deploy/install-pg.sh)\n%s\n' "$BLOCK" >> "$CF"; echo "Dodato u $CF."; fi
else
  echo "Ne nalazim Caddyfile. Dodaj ručno ovaj blok u Caddyfile AnythingMCP-a:"; echo "$BLOCK"
fi

say "4/6  Pokrećem PLANET GLOBAL dashboard"
$PG up -d --build
sleep 5
$PG ps
docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 \
  && echo "Caddy ponovo učitan." || { echo "Caddy reload nije uspeo – restartujem Caddy."; docker restart "$CADDY" >/dev/null; }

say "5/6  Podaci sa claude.ai"
if [ -f data-pg/import.json ] && [ ! -f data-pg/import.done ]; then
  $PG exec -T pg node server/cli.js import /data/import.json && mv data-pg/import.json data-pg/import.done
else
  echo "Nema data-pg/import.json (ili je već uvezen) – preskačem."
fi

say "6/6  Prvi korisnik (vlasnik)"
if $PG exec -T pg node server/cli.js users 2>/dev/null | grep -q '@'; then
  echo "Korisnici već postoje:"; $PG exec -T pg node server/cli.js users
else
  read -r -p "Tvoj email za prijavu: " CEO_EMAIL
  read -r -p "Ime i prezime: " CEO_NAME
  $PG exec -T pg node server/cli.js add-user "$CEO_EMAIL" "$CEO_NAME" ceo
fi

say "GOTOVO"
echo "PLANET GLOBAL dashboard: https://$DOMAIN"
echo "Ključeve (Claude, Google, Minimax) upiši u /opt/gardex-dashboard/.env.pg, pa:  $PG up -d"
echo "Prvi HTTPS sertifikat može da potraje do minut."
