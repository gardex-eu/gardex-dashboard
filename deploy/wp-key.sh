#!/usr/bin/env bash
# WordPress (gardex.eu) Application Password za Claude alate (Gardex baza → wp_*). Lozinka se ne prikazuje.
# Pokretanje:  bash /opt/gardex-dashboard/deploy/wp-key.sh
set -euo pipefail
cd /opt/gardex-dashboard
read -rp "1/2 WordPress korisničko ime (administrator): " U; U=$(printf '%s' "$U" | tr -d '\r' | sed 's/^ *//;s/ *$//')
while true; do
  P=""; while [ -z "$P" ]; do read -rp "2/2 Application Password (VIDI SE dok kucate – posle se briše sa ekrana): " P; P=$(printf '%s' "$P" | tr -d '\r[:space:]'); done
  printf '\033[1A\033[2K\r'   # obriši red sa lozinkom sa ekrana
  echo "2/2 Application Password: upisano (${#P} znakova)"
  C=$(curl -s -o /dev/null -w '%{http_code}' -u "$U:$P" "https://gardex.eu/wp-json/wp/v2/users/me?context=edit")
  if [ "$C" = "200" ]; then echo "   ✓ WordPress prihvata prijavu"; break; fi
  echo "   ✗ WordPress odbija (HTTP $C). Proverite korisničko ime i lozinku aplikacije."
done
t=$(mktemp); grep -v -E '^(WP_URL|WP_USER|WP_APP_PASSWORD)=' .env > "$t" || true
{ cat "$t"; printf 'WP_URL=https://gardex.eu\nWP_USER=%s\nWP_APP_PASSWORD=%s\n' "$U" "$P"; } > .env; rm -f "$t"; chmod 600 .env
docker compose up -d >/dev/null 2>&1
E=$(curl -s -o /dev/null -w '%{http_code}' -u "$U:$P" "https://gardex.eu/wp-json/gardex-claude/v1/info")
[ "$E" = "200" ] && echo "   ✓ Dodatak Gardex Claude Editor je aktivan" || echo "   ! Dodatak Gardex Claude Editor još nije aktivan (HTTP $E) – instalirajte ga u WordPressu."
echo "Gotovo."
