#!/usr/bin/env bash
# Upis Anthropic (Claude) API ključa na server. Ključ se ne prikazuje na ekranu.
# Pokretanje:  bash /opt/gardex-dashboard/deploy/claude-key.sh
set -euo pipefail
cd /opt/gardex-dashboard
K=""; while [ -z "$K" ]; do read -rsp "Nalepite Claude API ključ (sk-ant-api…) i Enter: " K; echo; K="$(printf '%s' "$K" | tr -d '\r[:space:]')"; done
case "$K" in sk-ant-api*) ;; *) echo "To ne liči na API ključ (treba da počinje sa sk-ant-api). Ništa nije upisano."; exit 1;; esac
put() { local f="$1"; [ -f "$f" ] || return 0; local t; t=$(mktemp); grep -v '^ANTHROPIC_API_KEY=' "$f" > "$t" || true; { cat "$t"; echo "ANTHROPIC_API_KEY=$K"; } > "$f"; rm -f "$t"; chmod 600 "$f"; }
put .env; echo "Gardex: upisano (${#K} znakova)."
if [ -f .env.pg ]; then read -rp "Upisati isti ključ i za PLANET GLOBAL? (d/n): " A; case "$A" in d*|D*) put .env.pg; echo "PLANET GLOBAL: upisano.";; esac; fi
echo "Restartujem…"
docker compose up -d >/dev/null 2>&1 && echo "Gardex restartovan."
[ -f .env.pg ] && docker compose -f docker-compose.pg.yml --env-file .env.pg up -d >/dev/null 2>&1 && echo "PLANET GLOBAL restartovan."
echo "Gotovo. Otvorite Gardex dashboard (osvežite) i probajte AI asistenta."
