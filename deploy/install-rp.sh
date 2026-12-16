#!/usr/bin/env bash
# Jednokratna instalacija REFRIGERANT PRO dashboarda na istom serveru (pored Gardexa, PLANET GLOBAL-a i AnythingMCP-a).
# Pokretanje (kao root):  bash /opt/gardex-dashboard/deploy/install-rp.sh
set -euo pipefail
cd "$(dirname "$0")/.."
CADDY="${CADDY_CONTAINER:-amcp-caddy}"
DOMAIN="${RP_DOMAIN:-rp.77-216-144-204.sslip.io}"
RP="docker compose -f docker-compose.rp.yml --env-file .env.rp"
say(){ printf '\n\033[1m%s\033[0m\n' "$*"; }
die(){ printf '\n\033[31mGREŠKA: %s\033[0m\n' "$*"; exit 1; }
command -v docker >/dev/null || die "Docker nije instaliran."
docker inspect "$CADDY" >/dev/null 2>&1 || die "Ne nalazim kontejner $CADDY. Proveri: docker ps"

say "1/5  Docker mreža"
NET="$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$CADDY" | awk '{print $1}')"
[ -n "$NET" ] || die "Ne mogu da pronađem mrežu kontejnera $CADDY"; echo "Mreža: $NET"

say "2/5  Podešavanja (.env.rp)"
if [ ! -f .env.rp ]; then
  SECRET="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)"
  GID=""; GSEC=""
  if [ -f .env.pg ]; then GID=$(grep '^GOOGLE_CLIENT_ID=' .env.pg | cut -d= -f2- || true); GSEC=$(grep '^GOOGLE_CLIENT_SECRET=' .env.pg | cut -d= -f2- || true); fi
  cat > .env.rp <<EOT
APP=refrigerantpro
DB_FILE=refrigerantpro.db
AMCP_NETWORK=$NET
DASHBOARD_DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
AGENT_MCP_SECRET=$SECRET
# Gmail klimaplin26@gmail.com (isti Google Cloud projekat kao PLANET GLOBAL); redirect URI: https://$DOMAIN/oauth/google
GOOGLE_CLIENT_ID=$GID
GOOGLE_CLIENT_SECRET=$GSEC
GMAIL_ADDRESS=klimaplin26@gmail.com
EOT
  chmod 600 .env.rp; echo ".env.rp napravljen."
else echo ".env.rp već postoji – ne diram ga."; fi
mkdir -p data-rp && chown -R 1000:1000 data-rp

say "3/5  HTTPS adresa ($DOMAIN)"
BLOCK="$DOMAIN {
	encode gzip
	reverse_proxy refrigerantpro-dashboard:8080
}"
CF="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}' "$CADDY")"
if [ -z "$CF" ] || [ ! -f "$CF" ]; then CF_DIR="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy"}}{{.Source}}{{end}}{{end}}' "$CADDY")"; [ -n "$CF_DIR" ] && CF="$CF_DIR/Caddyfile"; fi
if [ -n "$CF" ] && [ -f "$CF" ]; then
  if grep -q "refrigerantpro-dashboard:8080" "$CF"; then echo "Caddyfile već ima REFRIGERANT PRO."
  else cp "$CF" "$CF.bak-$(date +%Y%m%d%H%M%S)"; printf '\n# REFRIGERANT PRO dashboard (dodao deploy/install-rp.sh)\n%s\n' "$BLOCK" >> "$CF"; echo "Dodato u $CF."; fi
else echo "Ne nalazim Caddyfile. Dodaj ručno:"; echo "$BLOCK"; fi

say "4/5  Pokrećem REFRIGERANT PRO dashboard"
$RP up -d --build
sleep 5; $RP ps
docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 && echo "Caddy ponovo učitan." || { echo "Restartujem Caddy."; docker restart "$CADDY" >/dev/null; }

say "5/5  Prvi korisnik (vlasnik)"
if $RP exec -T rp node server/cli.js users 2>/dev/null | grep -q '@'; then $RP exec -T rp node server/cli.js users
else
  read -r -p "Vaš email za prijavu: " CEO_EMAIL
  read -r -p "Ime i prezime: " CEO_NAME
  $RP exec -T rp node server/cli.js add-user "$CEO_EMAIL" "$CEO_NAME" ceo
fi
say "GOTOVO"
echo "REFRIGERANT PRO dashboard: https://$DOMAIN   (prvi HTTPS sertifikat može da potraje do minut)"
echo "Sledeće: povežite sajtove:  bash /opt/gardex-dashboard/deploy/rp-woo-key.sh"
