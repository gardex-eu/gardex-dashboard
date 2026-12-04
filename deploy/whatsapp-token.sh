#!/usr/bin/env bash
# Poveže WhatsApp broj (test ili pravi) sa dashboardom preko tokena. Token se ne prikazuje.
# Pokretanje:  bash /opt/gardex-dashboard/deploy/whatsapp-token.sh <PHONE_NUMBER_ID> <WABA_ID>
set -euo pipefail
cd /opt/gardex-dashboard
PID=$(printf '%s' "${1:-}" | tr -cd '0-9'); WID=$(printf '%s' "${2:-}" | tr -cd '0-9')
[ -n "$PID" ] && [ -n "$WID" ] || { echo "Upotreba: bash $0 <Phone Number ID> <WhatsApp Business Account ID>"; exit 1; }
while true; do
  T=""; while [ -z "$T" ]; do read -rsp "Access token (Generate token → kopirati; ne vidi se): " T; echo; T=$(printf '%s' "$T" | tr -d '\r[:space:]'); done
  R=$(curl -s -H "Authorization: Bearer $T" "https://graph.facebook.com/v23.0/$PID?fields=display_phone_number,verified_name")
  if printf '%s' "$R" | grep -q '"display_phone_number"'; then break; fi
  echo "   ✗ Meta ne prihvata token za ovaj broj: $(printf '%s' "$R" | sed 's/.*"message":"\([^"]*\)".*/\1/'). Pokušajte ponovo."
done
NUM=$(printf '%s' "$R" | sed 's/.*"display_phone_number":"\([^"]*\)".*/\1/'); NAME=$(printf '%s' "$R" | grep -o '"verified_name":"[^"]*"' | cut -d'"' -f4 || true)
S=$(curl -s -X POST -H "Authorization: Bearer $T" "https://graph.facebook.com/v23.0/$WID/subscribed_apps")
printf '%s' "$S" | grep -q '"success":true' && echo "   ✓ Webhook uključen za ovaj nalog" || echo "   ! subscribed_apps: $S"
umask 077; printf '{"token":"%s","wabaId":"%s","phoneId":"%s","number":"%s","name":"%s","at":"%s"}' "$T" "$WID" "$PID" "$NUM" "$NAME" "$(date -u +%FT%TZ)" > data/whatsapp-secret.json
chown 1000:1000 data/whatsapp-secret.json 2>/dev/null || true
echo "Gotovo: povezan broj $NUM ${NAME:+($NAME)}. Osvežite dashboard → Podešavanja → WhatsApp."
