#!/usr/bin/env bash
# Jednokratna instalacija Gardex kontrolnog centra na serveru (pored AnythingMCP-a).
# Pokretanje (kao root, posle prvog GitHub deploy-a):  bash /opt/gardex-dashboard/deploy/install.sh
set -euo pipefail
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
CADDY="${CADDY_CONTAINER:-amcp-caddy}"
DOMAIN="${DASHBOARD_DOMAIN:-app.77-216-144-204.sslip.io}"

say(){ printf '\n\033[1m%s\033[0m\n' "$*"; }
die(){ printf '\n\033[31mGREŠKA: %s\033[0m\n' "$*"; exit 1; }

command -v docker >/dev/null || die "Docker nije instaliran."
docker inspect "$CADDY" >/dev/null 2>&1 || die "Ne nalazim kontejner $CADDY (AnythingMCP Caddy). Proveri: docker ps"

say "1/5  Docker mreža AnythingMCP-a"
NET="$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$CADDY" | awk '{print $1}')"
[ -n "$NET" ] || die "Ne mogu da pronađem mrežu kontejnera $CADDY"
echo "Mreža: $NET"

say "2/5  Podešavanja (.env)"
if [ ! -f .env ]; then
  SECRET="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40)"
  read -r -p "AnythingMCP API ključ servera Default, počinje sa mcp_ (Enter = dodaćeš kasnije): " AMCPKEY || true
  cat > .env <<EOF
AMCP_NETWORK=$NET
DASHBOARD_DOMAIN=$DOMAIN
AGENT_MCP_SECRET=$SECRET
AMCP_URL=https://77-216-144-204.sslip.io/mcp/cmx0zwrl5000520ocxb8xo8i5
AMCP_API_KEY=${AMCPKEY:-}
AMCP_AUTH_HEADER=X-API-Key
AMCP_AUTH_PREFIX=
EOF
  chmod 600 .env
  echo ".env napravljen."
else
  grep -q '^AMCP_NETWORK=' .env || echo "AMCP_NETWORK=$NET" >> .env
  echo ".env već postoji – ne diram ga."
fi
mkdir -p data && chown -R 1000:1000 data

say "3/5  HTTPS adresa preko AnythingMCP Caddy-ja"
CF="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}' "$CADDY")"
BLOCK="$DOMAIN {
	encode gzip
	reverse_proxy gardex-dashboard:8080
}"
if [ -n "$CF" ] && [ -f "$CF" ]; then
  if grep -q "gardex-dashboard:8080" "$CF"; then
    echo "Caddyfile već ima dashboard ($CF)."
  else
    cp "$CF" "$CF.bak-$(date +%Y%m%d%H%M%S)"
    printf '\n# Gardex kontrolni centar (dodao deploy/install.sh)\n%s\n' "$BLOCK" >> "$CF"
    echo "Dodato u $CF (rezervna kopija: $CF.bak-*)."
  fi
  CF_DIR="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy"}}{{.Source}}{{end}}{{end}}' "$CADDY")"
else
  CF_DIR="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy"}}{{.Source}}{{end}}{{end}}' "$CADDY")"
  if [ -n "$CF_DIR" ] && [ -f "$CF_DIR/Caddyfile" ]; then
    CF="$CF_DIR/Caddyfile"
    grep -q "gardex-dashboard:8080" "$CF" || { cp "$CF" "$CF.bak-$(date +%Y%m%d%H%M%S)"; printf '\n# Gardex kontrolni centar (dodao deploy/install.sh)\n%s\n' "$BLOCK" >> "$CF"; }
    echo "Caddyfile: $CF"
  else
    echo "Ne nalazim Caddyfile na disku. Dodaj ručno u Caddyfile AnythingMCP-a ovaj blok i ponovo pokreni Caddy:"
    echo "$BLOCK"
  fi
fi

say "4/5  Pokrećem dashboard"
docker compose up -d --build
sleep 4
docker compose ps
docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 \
  && echo "Caddy ponovo učitan." || { echo "Caddy reload nije uspeo – restartujem Caddy kontejner."; docker restart "$CADDY" >/dev/null; }

say "5/5  Prvi korisnik (CEO)"
if docker compose exec -T app node server/cli.js users 2>/dev/null | grep -q '@'; then
  echo "Korisnici već postoje:"; docker compose exec -T app node server/cli.js users
else
  read -r -p "Tvoj email za prijavu: " CEO_EMAIL
  read -r -p "Ime i prezime: " CEO_NAME
  docker compose exec -T app node server/cli.js add-user "$CEO_EMAIL" "$CEO_NAME" ceo
fi

SECRET="$(grep '^AGENT_MCP_SECRET=' .env | cut -d= -f2)"
say "GOTOVO"
echo "Dashboard:        https://$DOMAIN"
echo "MCP za agente:    https://$DOMAIN/agent-mcp/$SECRET"
echo "                  (ovu adresu dodaj u claude.ai kao konektor 'Gardex baza'; ne deli je nikome)"
echo "Prvi HTTPS sertifikat može da potraje do minut."
