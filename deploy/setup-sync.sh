#!/usr/bin/env bash
# Sets up the AOChat sync server on an Ubuntu server, or updates it to the commit this checkout is on.
# The desktop app uploads its encrypted account packages there; the server cannot read them.
# Admins see accounts and activity at https://$DOMAIN/admin/; add one with `sudo aochat-sync-admin add <email>`.
# Run as root from a checkout of the repository. Safe to run again.
#
#   DOMAIN=...    the address (default sync.aochat.nexstrides.org); it must point at this server
#   SKIP_HTTPS=1  serve plain HTTP only, for a test server
set -euo pipefail

DOMAIN="${DOMAIN:-sync.aochat.nexstrides.org}"
OWNER=aochat-sync                   # the service's system user
APP=/srv/aochat-sync                # releases/<commit>, current -> the release that runs
DATA=/var/lib/aochat-sync           # the database and the encrypted packages
SETTINGS=/etc/aochat-sync/env       # settings and the server's secret; only root can read it
BACKUPS=/var/backups/aochat-sync
PORT=4730                           # the service, for nginx only
CONF=/etc/nginx/sites-available/aochat-sync
LINK=/etc/nginx/sites-enabled/aochat-sync
CERT=/etc/letsencrypt/live/$DOMAIN
KEEP_RELEASES=3

repo=$(cd "$(dirname "$0")/.." && pwd)
say() { printf '\n== %s\n' "$*"; }
fail() { echo "$*" >&2; exit 1; }
in_repo() { git -c safe.directory="$repo" -C "$repo" "$@"; }
[ "$(id -u)" -eq 0 ] || fail "Please run this with sudo."
cd /

taken=$(grep -RlwF "$DOMAIN" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null | grep -vxF "$LINK" || true)
[ -z "$taken" ] || fail "nginx already has a site for $DOMAIN: $taken. Remove it, then run this again."

say "Checking the programs this needs"
node=$(command -v node || true)
if [ -z "$node" ] || ! "$node" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  fail "This needs Node.js 22 or later: https://nodejs.org/en/download"
fi
npm=$(command -v npm || true)
[ -n "$npm" ] || fail "This needs npm, which comes with Node.js."
packages=()
needed=(nginx:nginx curl:curl git:git)
[ "${SKIP_HTTPS:-}" = 1 ] || needed+=(certbot:certbot)
for item in "${needed[@]}"; do
  command -v "${item%%:*}" >/dev/null || packages+=("${item#*:}")
done
[[ " ${packages[*]-} " != *" certbot "* ]] || packages+=(python3-certbot-nginx)
if [ "${#packages[@]}" -gt 0 ]; then
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq "${packages[@]}"
fi
in_repo rev-parse --git-dir >/dev/null 2>&1 || fail "Run this from a checkout of the AOChat repository."
echo "Node.js $("$node" -v), from $node."

say "Settings"
install -d -m 700 /etc/aochat-sync
[ -f "$SETTINGS" ] || install -m 600 /dev/null "$SETTINGS"
# Adds a setting with its default when it is missing. Values that are there are never changed.
setting() { grep -q "^$1=" "$SETTINGS" || printf '%s=%s\n' "$1" "$2" >> "$SETTINGS"; }
setting SYNC_SECRET "$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
setting SYNC_MAX_MB 256
setting SYNC_MAX_TOTAL_MB 20480
setting SYNC_MAX_USERS 200
setting SYNC_SIGNUP open
setting SYNC_SESSION_DAYS 180
setting SYNC_LOG_DAYS 90
chown root:root "$SETTINGS"
chmod 600 "$SETTINGS"
max_mb=$(sed -n 's/^SYNC_MAX_MB=\([0-9]*\)$/\1/p' "$SETTINGS" | tail -1)
[ -n "$max_mb" ] || fail "SYNC_MAX_MB in $SETTINGS has to be a number of megabytes."
echo "Set in $SETTINGS: $(grep -oE '^[A-Z_]+=' "$SETTINGS" | tr -d = | paste -sd' ' -)"

say "System user and folders"
id -u "$OWNER" >/dev/null 2>&1 \
  || useradd --system --user-group --home-dir "$APP" --no-create-home --shell /usr/sbin/nologin "$OWNER"
install -d -o root -g root -m 755 "$APP" "$APP/releases"
install -d -o "$OWNER" -g "$OWNER" -m 700 "$APP/.npm"    # npm's download cache for the builds
install -d -o "$OWNER" -g "$OWNER" -m 700 "$DATA" "$BACKUPS"
echo "Data in $DATA, releases in $APP/releases, nightly backups in $BACKUPS."

say "Building"
commit=$(in_repo rev-parse HEAD)
short=${commit::7}
[ -z "$(in_repo status --porcelain --untracked-files=no)" ] || echo "Changes that are not committed are left out."
release=$APP/releases/$commit
if [ -f "$release/.release-complete" ]; then
  echo "Commit $short is already built."
else
  echo "Commit $short: $(in_repo log -1 --format=%s "$commit")"
  build=$(mktemp -d "$APP/build-XXXXXX")
  trap 'rm -rf "$build"' EXIT
  chown "$OWNER:$OWNER" "$build"
  in_repo archive "$commit" | runuser -u "$OWNER" -- tar -x -C "$build"
  # As the service's user, and with --ignore-scripts, so no package runs install code of its own.
  # Only the sync server's packages; SQLite comes prebuilt.
  # shellcheck disable=SC2016  # $1 is for the inner sh
  runuser -u "$OWNER" -- env HOME="$build" npm_config_cache="$APP/.npm" npm_config_update_notifier=false \
    PATH="$(dirname "$node"):/usr/bin:/bin" \
    sh -c 'cd "$1" && npm ci --ignore-scripts --no-audit --no-fund -w sync && npm run build -w sync' sh "$build"
  rm -rf "$release"
  mkdir -p "$release"
  cp -r "$build/sync/dist/." "$release/"
  rm -rf "$build"
  trap - EXIT
  # The service can read its code but not change it.
  chown -R root:root "$release"
  chmod -R u=rwX,go=rX "$release"
  printf '%s\n' "$commit" > "$release/.release-complete"
fi

say "The sync service"
previous=
[ ! -L "$APP/current" ] || previous=$(readlink -f "$APP/current")
write_unit() {
  cat <<UNIT
[Unit]
Description=AOChat sync server
Wants=network-online.target
After=network-online.target

[Service]
User=$OWNER
Group=$OWNER
EnvironmentFile=$SETTINGS
Environment=NODE_ENV=production SYNC_HOST=127.0.0.1 SYNC_PORT=$PORT SYNC_DATA_DIR=$DATA SYNC_RELEASE=$1
ExecStart=$node $APP/current/index.mjs
Restart=always
RestartSec=5
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$DATA
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LockPersonality=yes
MemoryMax=1G

[Install]
WantedBy=multi-user.target
UNIT
}
switch_to() {
  ln -sfn "$1" "$APP/current.new" && mv -T "$APP/current.new" "$APP/current"
  write_unit "$(cut -c1-7 "$1/.release-complete")" > /etc/systemd/system/aochat-sync.service
  systemctl daemon-reload
}
switch_to "$release"
systemctl enable --quiet aochat-sync.service
systemctl restart aochat-sync.service

healthy() { curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/sync/health" 2>/dev/null | grep -qF "\"release\":\"$short\""; }
ready=
for _ in $(seq 1 30); do
  if healthy; then ready=1; break; fi
  sleep 1
done
if [ -z "$ready" ]; then
  journalctl -u aochat-sync.service -n 30 --no-pager >&2 || true
  if [ -n "$previous" ] && [ "$previous" != "$release" ] && [ -f "$previous/.release-complete" ]; then
    switch_to "$previous"
    systemctl restart aochat-sync.service
    fail "Commit $short did not answer its health check (see above), so the release that ran before is back."
  fi
  fail "The sync server did not answer its health check (see above)."
fi
echo "The sync server runs commit $short."
# Older releases, except the one that ran before.
find "$APP/releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' | sort -rn | tail -n +$((KEEP_RELEASES + 1)) | cut -d' ' -f2- |
  while read -r old; do
    [ "$old" = "$previous" ] || rm -rf "$old"
  done

say "The admin command"
cat > /usr/local/sbin/aochat-sync-admin <<SCRIPT
#!/usr/bin/env bash
# Adds, resets, removes or lists the admins of the sync dashboard. Written by setup-sync.sh.
set -euo pipefail
[ "\$(id -u)" -eq 0 ] || { echo "Please run this with sudo." >&2; exit 1; }
cd /
exec runuser -u $OWNER -- env SYNC_DATA_DIR=$DATA $node $APP/current/index.mjs admin "\$@"
SCRIPT
chmod 755 /usr/local/sbin/aochat-sync-admin
admins=$(aochat-sync-admin list | grep -c '@' || true)
echo "aochat-sync-admin add|reset|remove <email>, or list. Admins now: $admins."

say "Nightly backup"
install -d -m 755 /usr/local/lib/aochat-sync
cat > /usr/local/lib/aochat-sync/backup.sh <<'SCRIPT'
#!/usr/bin/env bash
# Copies the sync database and the encrypted packages into a dated folder, and keeps seven days.
set -euo pipefail
dest=/var/backups/aochat-sync/$(date +%F)
mkdir -p "$dest"
node /srv/aochat-sync/current/index.mjs backup "$dest"
mkdir -p "$dest/packages"
cp -a /var/lib/aochat-sync/packages/. "$dest/packages/"
find /var/backups/aochat-sync -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} +
SCRIPT
chmod 755 /usr/local/lib/aochat-sync/backup.sh
cat > /etc/systemd/system/aochat-sync-backup.service <<UNIT
[Unit]
Description=Back up the AOChat sync server

[Service]
Type=oneshot
User=$OWNER
Group=$OWNER
EnvironmentFile=$SETTINGS
Environment=SYNC_DATA_DIR=$DATA PATH=$(dirname "$node"):/usr/bin:/bin
ExecStart=/usr/local/lib/aochat-sync/backup.sh
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$DATA $BACKUPS
ProtectHome=yes
PrivateTmp=yes
UNIT
cat > /etc/systemd/system/aochat-sync-backup.timer <<UNIT
[Unit]
Description=Back up the AOChat sync server every night

[Timer]
OnCalendar=*-*-* 03:40
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --quiet --now aochat-sync-backup.timer
echo "Every night into $BACKUPS, for seven days."

# The whole nginx file is written here, so running the script again updates it.
proxy() {
  cat <<NGINX
        proxy_pass http://127.0.0.1:$PORT;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        # Only the address nginx sees, so a visitor cannot choose the one that is rate-limited.
        proxy_set_header X-Forwarded-For \$remote_addr;
NGINX
}
write_nginx() {
  echo "# Written by setup-sync.sh, which replaces changes made here."
  # shellcheck disable=SC2016
  echo 'limit_req_zone $binary_remote_addr zone=aochat_sync_auth:1m rate=20r/m;'
  # shellcheck disable=SC2016
  echo 'limit_req_zone $binary_remote_addr zone=aochat_sync:1m rate=120r/m;'
  if [ -f "$CERT/fullchain.pem" ]; then
    cat <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    return 301 https://\$host\$request_uri;
}
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    ssl_certificate $CERT/fullchain.pem;
    ssl_certificate_key $CERT/privkey.pem;
    add_header Strict-Transport-Security "max-age=63072000" always;
NGINX
    if [ -f /etc/letsencrypt/options-ssl-nginx.conf ]; then echo "    include /etc/letsencrypt/options-ssl-nginx.conf;"; else echo "    ssl_protocols TLSv1.2 TLSv1.3;"; fi
    if [ -f /etc/letsencrypt/ssl-dhparams.pem ]; then echo "    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"; fi
  else
    printf 'server {\n    listen 80;\n    listen [::]:80;\n'
  fi
  cat <<NGINX
    server_name $DOMAIN;
    add_header X-Content-Type-Options "nosniff" always;
    # The dashboard's forms send their origin, which it checks; with no-referrer browsers would send "null".
    add_header Referrer-Policy "same-origin" always;
    add_header Cache-Control "no-store" always;
    client_max_body_size 64k;
    limit_req_status 429;

    # The encrypted packages, streamed to and from the service as they come.
    location = /api/sync/package {
        limit_req zone=aochat_sync burst=20 nodelay;
        client_max_body_size $((max_mb + 1))m;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 30m;
        proxy_send_timeout 30m;
        client_body_timeout 5m;
$(proxy)
    }
    location ~ ^/api/sync/(prelogin|signup|login|recover|password|account)$ {
        limit_req zone=aochat_sync_auth burst=10 nodelay;
$(proxy)
    }
    location /api/sync/ {
        limit_req zone=aochat_sync burst=40 nodelay;
$(proxy)
    }
    # The admin dashboard: accounts and activity, never the synced data.
    location = /admin/login {
        limit_req zone=aochat_sync_auth burst=10 nodelay;
$(proxy)
    }
    location /admin/ {
        limit_req zone=aochat_sync burst=40 nodelay;
$(proxy)
    }
    location = /admin {
        return 301 /admin/;
    }
    location / {
        return 404;
    }
}
NGINX
}
apply_nginx() {
  local before
  before=$(cat "$CONF" 2>/dev/null || true)
  write_nginx > "$CONF"
  ln -sfn "$CONF" "$LINK"
  if ! nginx -t 2>/dev/null; then
    nginx -t || true
    if [ -n "$before" ]; then printf '%s\n' "$before" > "$CONF"; else rm -f "$LINK"; fi
    fail "nginx did not accept the new settings, so the old ones stay. Your sites are unchanged."
  fi
  systemctl enable --quiet --now nginx
  systemctl reload nginx
}

say "Address"
apply_nginx
https="It uses HTTPS."
if [ ! -f "$CERT/fullchain.pem" ]; then
  if [ "${SKIP_HTTPS:-}" = 1 ]; then
    https="It has no HTTPS (SKIP_HTTPS=1)."
  elif getent ahostsv4 "$DOMAIN" >/dev/null; then
    if certbot certonly --nginx -n -d "$DOMAIN" --deploy-hook 'systemctl reload nginx'; then
      apply_nginx
    else
      https="certbot could not get a certificate (see above). It answers over HTTP only; run this again to retry."
    fi
  else
    https="It has no HTTPS yet. Point $DOMAIN at this server, wait a few minutes, then run this again."
  fi
fi

say "Finished"
echo "The AOChat sync server answers at $DOMAIN/api/sync. $https"
echo "Accounts: $(grep '^SYNC_SIGNUP=' "$SETTINGS" | cut -d= -f2) sign-up, up to $(grep '^SYNC_MAX_USERS=' "$SETTINGS" | cut -d= -f2); packages up to $max_mb MB each."
echo "Activity is kept $(grep '^SYNC_LOG_DAYS=' "$SETTINGS" | cut -d= -f2) days. The dashboard is at $DOMAIN/admin/."
[ "$admins" != 0 ] || echo "It has no admin yet. Make yourself one with: sudo aochat-sync-admin add <your email>"
