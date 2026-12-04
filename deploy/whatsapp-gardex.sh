#!/usr/bin/env bash
# WhatsApp (Meta aplikacija "Gardex Inbox") za Gardex dashboard. App Secret se ne prikazuje.
# Pokretanje:  bash /opt/gardex-dashboard/deploy/whatsapp-gardex.sh
set -euo pipefail
cd /opt/gardex-dashboard
read -rp "1/3 App ID (brojevi, Meta → App settings → Basic): " AID; AID=$(printf '%s' "$AID" | tr -cd '0-9')
read -rp "2/3 Configuration ID (Facebook Login for Business → Configurations): " CID; CID=$(printf '%s' "$CID" | tr -cd '0-9')
SEC=""; while [ -z "$SEC" ]; do read -rsp "3/3 App Secret (Show → kopirati; ne vidi se): " SEC; echo; SEC=$(printf '%s' "$SEC" | tr -d '\r[:space:]'); done
[ -n "$AID" ] && [ -n "$CID" ] || { echo "App ID i Configuration ID moraju biti brojevi. Ništa nije upisano."; exit 1; }
VT=$(grep '^WA_VERIFY_TOKEN=' .env | cut -d= -f2- || true); [ -n "$VT" ] || VT=$(openssl rand -hex 16)
t=$(mktemp); grep -v -E '^(WA_APP_ID|WA_APP_SECRET|WA_CONFIG_ID|WA_VERIFY_TOKEN)=' .env > "$t" || true
{ cat "$t"; printf 'WA_APP_ID=%s\nWA_APP_SECRET=%s\nWA_CONFIG_ID=%s\nWA_VERIFY_TOKEN=%s\n' "$AID" "$SEC" "$CID" "$VT"; } > .env; rm -f "$t"; chmod 600 .env
docker compose up -d >/dev/null 2>&1
D=$(grep '^DASHBOARD_DOMAIN=' .env | cut -d= -f2-)
echo "Gotovo. U Meta aplikaciji → WhatsApp → Configuration → Webhook upišite:"
echo "  Callback URL:  https://$D/wa/webhook"
echo "  Verify token:  $VT"
echo "i uključite polja: messages, smb_message_echoes, history, smb_app_state_sync"
