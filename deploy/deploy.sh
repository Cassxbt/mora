#!/usr/bin/env bash
# Ships the committed tree to the server, builds the glasses app and the judge site for its HTTPS
# origin, and restarts. The site build runs the full test suite first.
#   MORA_SSH=ubuntu@host MORA_HOST=host.sslip.io deploy/deploy.sh
set -euo pipefail
: "${MORA_SSH:?ubuntu@host}" "${MORA_HOST:?public hostname}"
KEY=${MORA_SSH_KEY:-.keys/lightsail_ed25519}
# What runs must be exactly the commit it reports.
git diff --quiet HEAD || { echo "Commit or stash your changes first: deploy ships HEAD." >&2; exit 1; }
ssh_() { ssh -i "$KEY" "$MORA_SSH" "$@"; }

VITE_MORA_API="https://$MORA_HOST" npm run build --prefix glasses
MORA_HOST="$MORA_HOST" npm run build:site
git archive --format=tar HEAD | ssh_ "rm -rf /opt/mora/* && tar -x -C /opt/mora && echo $(git rev-parse HEAD) > /opt/mora/REVISION"
tar -C glasses/dist -cf - . | ssh_ 'rm -rf /srv/mora-glasses/* && tar -x -C /srv/mora-glasses'
ssh_ 'sudo install -d -o ubuntu -g ubuntu /srv/mora-site'
tar -C site/dist -cf - . | ssh_ 'rm -rf /srv/mora-site/* && tar -x -C /srv/mora-site'
ssh_ "sudo install -m 644 /opt/mora/deploy/mora.service /etc/systemd/system/mora.service \
  && sudo install -m 644 /opt/mora/deploy/Caddyfile /etc/caddy/Caddyfile \
  && sudo mkdir -p /etc/systemd/system/caddy.service.d \
  && printf '[Service]\nEnvironment=MORA_HOST=$MORA_HOST\n' | sudo tee /etc/systemd/system/caddy.service.d/mora.conf >/dev/null \
  && sudo sed -i '/^MORA_SITE=/d' /etc/mora.env && echo 'MORA_SITE=https://$MORA_HOST' | sudo tee -a /etc/mora.env >/dev/null \
  && sudo systemctl daemon-reload && sudo systemctl enable --now mora caddy \
  && sudo systemctl restart mora && sudo systemctl reload-or-restart caddy"
echo "Deployed https://$MORA_HOST"
