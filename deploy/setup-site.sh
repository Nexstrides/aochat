#!/usr/bin/env bash
# Puts the AOChat website (the site/ folder) on an Ubuntu server with nginx and
# keeps it in step with the repository. Run as root. Safe to run again.
set -euo pipefail

DOMAIN="${DOMAIN:-aochat.nexstrides.org}"
REPO="${REPO:-https://github.com/nexstrides/nexstrides-aochat.git}"
BRANCH="${BRANCH:-master}"
DIR=/var/www/aochat
OWNER=aochat-site
CONF=/etc/nginx/sites-available/aochat-site
LINK=/etc/nginx/sites-enabled/aochat-site

say() { printf '\n== %s\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Please run this with sudo." >&2; exit 1; }

# Another nginx site must not already answer for this name.
taken=$(grep -RlF "$DOMAIN" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null | grep -vxF "$LINK" || true)
if [ -n "$taken" ]; then
  echo "nginx already has a site for $DOMAIN:" >&2
  echo "$taken" >&2
  echo "Remove that file, then run this again." >&2
  exit 1
fi

say "Installing git, nginx and certbot"
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -yq git curl nginx certbot python3-certbot-nginx

say "Getting the website"
id -u "$OWNER" >/dev/null 2>&1 || useradd --system --user-group --home-dir "$DIR" --no-create-home --shell /usr/sbin/nologin "$OWNER"
install -d -o "$OWNER" -g "$OWNER" -m 755 "$DIR"
as_owner() { runuser -u "$OWNER" -- env HOME="$DIR" "$@"; }
if [ ! -d "$DIR/.git" ]; then
  # Only the site/ folder is checked out; the app's source is not needed here.
  as_owner git clone --quiet --depth 1 --sparse --branch "$BRANCH" "$REPO" "$DIR"
  as_owner git -C "$DIR" sparse-checkout set site
fi
[ -f "$DIR/site/index.html" ] || { echo "site/index.html is missing from $REPO ($BRANCH)." >&2; exit 1; }

say "Checking for updates every two minutes"
cat > /etc/systemd/system/aochat-site.service <<UNIT
[Unit]
Description=Update the AOChat website from its repository
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=$OWNER
WorkingDirectory=$DIR
Environment=HOME=$DIR GIT_TERMINAL_PROMPT=0
ExecStart=/usr/bin/git fetch --quiet --depth 1 origin $BRANCH
ExecStart=/usr/bin/git reset --quiet --hard FETCH_HEAD
TimeoutStartSec=90
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$DIR
UNIT
cat > /etc/systemd/system/aochat-site.timer <<'UNIT'
[Unit]
Description=Update the AOChat website regularly

[Timer]
OnBootSec=1min
OnUnitInactiveSec=2min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl start aochat-site.service
systemctl enable --now aochat-site.timer

if [ ! -f "$CONF" ]; then
  say "Adding $DOMAIN to nginx"
  cat > "$CONF" <<NGINX
server {
    listen 80;
    server_name $DOMAIN;
    root $DIR/site;
    index index.html;

    gzip on;
    gzip_types text/css application/javascript text/javascript image/svg+xml;

    # Browsers keep a copy but ask whether it changed, so updates show at once.
    add_header Cache-Control "no-cache" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Content-Security-Policy "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src https://api.github.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" always;

    location / {
        try_files \$uri \$uri/ =404;
    }
}
NGINX
fi
ln -sfn "$CONF" "$LINK"
if ! nginx -t; then
  rm -f "$LINK"
  echo "nginx did not accept the settings, so $DOMAIN was left off. Your other sites are unchanged." >&2
  exit 1
fi
systemctl reload nginx

if [ ! -d "/etc/letsencrypt/live/$DOMAIN" ]; then
  if ! getent ahostsv4 "$DOMAIN" >/dev/null; then
    echo
    echo "$DOMAIN has no address yet. Add the A record at Namecheap, wait a few minutes, then run this again to turn on HTTPS."
    exit 0
  fi
  say "Turning on HTTPS"
  certbot --nginx -d "$DOMAIN" --redirect
fi

say "Done: https://$DOMAIN"
