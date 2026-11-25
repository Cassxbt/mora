#!/usr/bin/env bash
# Ships the committed tree to the server, builds the glasses app for its HTTPS origin, and restarts.
#   MORA_SSH=ubuntu@host MORA_HOST=host.sslip.io deploy/deploy.sh
set -euo pipefail
: "${MORA_SSH:?ubuntu@host}" "${MORA_HOST:?public hostname}"
KEY=${MORA_SSH_KEY:-.keys/lightsail_ed25519}
ssh_() { ssh -i "$KEY" "$MORA_SSH" "$@"; }

VITE_MORA_API="https://$MORA_HOST" npm run build --prefix glasses
git archive --format=tar HEAD | ssh_ 'rm -rf /opt/mora/* && tar -x -C /opt/mora'
tar -C glasses/dist -cf - . | ssh_ 'rm -rf /srv/mora-glasses/* && tar -x -C /srv/mora-glasses'
ssh_ "sudo install -m 644 /opt/mora/deploy/mora.service /etc/systemd/system/mora.service \
  && sudo install -m 644 /opt/mora/deploy/Caddyfile /etc/caddy/Caddyfile \
  && sudo mkdir -p /etc/systemd/system/caddy.service.d \
  && printf '[Service]\nEnvironment=MORA_HOST=$MORA_HOST\n' | sudo tee /etc/systemd/system/caddy.service.d/mora.conf >/dev/null \
  && sudo systemctl daemon-reload && sudo systemctl enable --now mora caddy \
  && sudo systemctl restart mora && sudo systemctl reload-or-restart caddy"
echo "Deployed https://$MORA_HOST"
