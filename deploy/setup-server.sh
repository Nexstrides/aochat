#!/usr/bin/env bash
# Sets up an Ubuntu server for the AOChat website: the pages, the downloads and
# the contact form. GitHub sends the pages and installers here (publish.sh).
# Needs contact.py next to it. Run as root. Safe to run again.
#
#   NEW_KEY=1  make a new key for GitHub and stop accepting the old one
set -euo pipefail

DOMAIN="${DOMAIN:-aochat.nexstrides.org}"
MAILBOX="${MAILBOX:-it@nexstrides.org}"
SMTP_HOST="${SMTP_HOST:-mail.privateemail.com}"

WEB=/var/www/aochat-web          # pages/ and downloads/, the only place GitHub can write to
OWNER=aochat-site
OWNER_HOME=/var/lib/aochat-site  # belongs to root, so the key's limits cannot be changed with the key
CONTACT_PORT=4710
PASSWORD=/etc/aochat/contact-password
CONF=/etc/nginx/sites-available/aochat-site
LINK=/etc/nginx/sites-enabled/aochat-site
CERT=/etc/letsencrypt/live/$DOMAIN
OLD=/var/www/aochat              # where the first version of this script kept a copy of the repository

here=$(cd "$(dirname "$0")" && pwd)
say() { printf '\n== %s\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Please run this with sudo." >&2; exit 1; }
[ -f "$here/contact.py" ] || { echo "Please copy contact.py into the same folder as this script." >&2; exit 1; }

# Another nginx site must not already answer for this name.
taken=$(grep -RlF "$DOMAIN" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null | grep -vxF "$LINK" || true)
if [ -n "$taken" ]; then
  printf 'nginx already has a site for %s:\n%s\nRemove that file, then run this again.\n' "$DOMAIN" "$taken" >&2
  exit 1
fi

say "Checking the programs this needs"
packages=()
for item in nginx:nginx rsync:rsync rrsync:rsync python3:python3 curl:curl ssh-keygen:openssh-client certbot:certbot; do
  command -v "${item%%:*}" >/dev/null || packages+=("${item#*:}")
done
# certbot's nginx part is a package of its own.
[[ " ${packages[*]-} " != *" certbot "* ]] || packages+=(python3-certbot-nginx)
if [ "${#packages[@]}" -gt 0 ]; then
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq "${packages[@]}"
fi
command -v rrsync >/dev/null || { echo "This needs rrsync, which comes with rsync on Ubuntu 22.04 and later." >&2; exit 1; }

say "Preparing the folders"
# The first version fetched the repository every two minutes. GitHub sends the site now.
if [ -f /etc/systemd/system/aochat-site.timer ]; then
  systemctl disable --now aochat-site.timer || true
  systemctl stop aochat-site.service || true
  rm -f /etc/systemd/system/aochat-site.timer /etc/systemd/system/aochat-site.service
  systemctl daemon-reload
fi
# rrsync needs a shell to start from; the key allows nothing else, and there is no password.
if id -u "$OWNER" >/dev/null 2>&1; then
  usermod --home "$OWNER_HOME" --shell /bin/sh "$OWNER"
else
  useradd --system --user-group --home-dir "$OWNER_HOME" --no-create-home --shell /bin/sh "$OWNER"
fi
usermod --password '*' "$OWNER"
install -d -o root -g root -m 755 "$OWNER_HOME" "$OWNER_HOME/.ssh"
install -d -o "$OWNER" -g "$OWNER" -m 755 "$WEB" "$WEB/pages" "$WEB/downloads"
if [ ! -f "$WEB/pages/index.html" ]; then
  # Keep showing the current page until GitHub sends the new one.
  if [ -f "$OLD/site/index.html" ]; then
    cp -r "$OLD/site/." "$WEB/pages/"
  else
    echo '<!DOCTYPE html><title>AOChat</title><p>AOChat is on its way.</p>' > "$WEB/pages/index.html"
  fi
  chown -R "$OWNER:$OWNER" "$WEB/pages"
fi

say "Access for GitHub"
keys=$OWNER_HOME/.ssh/authorized_keys
private_key=
if [ ! -s "$keys" ] || [ "${NEW_KEY:-}" = 1 ]; then
  temp=$(mktemp -d)
  trap 'rm -rf "${temp:?}"' EXIT
  ssh-keygen -q -t ed25519 -N '' -C 'GitHub publishes the AOChat website' -f "$temp/key"
  # This key can only send files into $WEB: no shell, no reading, no tunnels.
  printf 'restrict,command="%s -wo %s" %s\n' "$(command -v rrsync)" "$WEB" "$(cat "$temp/key.pub")" > "$keys"
  chmod 644 "$keys"
  private_key=$(cat "$temp/key")
else
  echo "Already set up. To replace the key, run this again with NEW_KEY=1."
fi
sshd_settings=$(sshd -T 2>/dev/null || true)
ssh_port=$(awk '$1 == "port" { print $2; exit }' <<<"$sshd_settings")
if grep -qiE '^(allowusers|allowgroups) ' <<<"$sshd_settings"; then
  echo "Note: your SSH settings only let some users in. Add $OWNER to AllowUsers or AllowGroups in /etc/ssh/sshd_config."
fi

say "Contact form"
install -D -m 755 "$here/contact.py" /usr/local/lib/aochat/contact.py
install -d -m 700 /etc/aochat
[ -f "$PASSWORD" ] || install -m 600 /dev/null "$PASSWORD"
if [ -t 0 ]; then
  if [ -s "$PASSWORD" ]; then hint="press Enter to keep the saved one"; else hint="press Enter to do this later"; fi
  echo "Messages are sent from and to $MAILBOX, so this needs the password of that mailbox."
  read -rsp "Password ($hint, typing stays hidden): " typed || true
  echo
  [ -z "${typed:-}" ] || printf '%s' "$typed" > "$PASSWORD"
  unset typed
fi
smtp_port=465
mail_result="The contact form has no mailbox password yet. Messages wait on this server until you run this again and enter it."
if [ -s "$PASSWORD" ]; then
  mail_result="The contact form cannot send email yet. Messages wait on this server and are tried again every ten minutes."
  for port in 465 587; do
    echo "Sending a test email through $SMTP_HOST, port $port"
    if CONTACT_TO="$MAILBOX" SMTP_USER="$MAILBOX" SMTP_HOST="$SMTP_HOST" SMTP_PORT="$port" python3 /usr/local/lib/aochat/contact.py --test; then
      smtp_port=$port
      mail_result="The contact form works. A test email is on its way to $MAILBOX."
      break
    fi
  done
fi
cat > /etc/systemd/system/aochat-contact.service <<UNIT
[Unit]
Description=AOChat contact form
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=/usr/bin/python3 /usr/local/lib/aochat/contact.py
Environment=CONTACT_SITE=https://$DOMAIN CONTACT_TO=$MAILBOX CONTACT_PORT=$CONTACT_PORT
Environment=SMTP_HOST=$SMTP_HOST SMTP_PORT=$smtp_port SMTP_USER=$MAILBOX
LoadCredential=contact-password:$PASSWORD
DynamicUser=yes
StateDirectory=aochat-contact
StateDirectoryMode=0700
Restart=always
RestartSec=5
ProtectHome=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
MemoryMax=200M

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --quiet aochat-contact.service
systemctl restart aochat-contact.service

# The whole nginx file is written by this function, so running the script again updates it.
write_nginx() {
  echo "# Written by setup-server.sh, which replaces changes made here."
  # shellcheck disable=SC2016
  echo 'limit_req_zone $binary_remote_addr zone=aochat_contact:1m rate=6r/m;'
  if [ -f "$CERT/fullchain.pem" ]; then
    cat <<NGINX
server {
    listen 80;
    server_name $DOMAIN;
    return 301 https://\$host\$request_uri;
}
server {
    listen 443 ssl;
    ssl_certificate $CERT/fullchain.pem;
    ssl_certificate_key $CERT/privkey.pem;
NGINX
    if [ -f /etc/letsencrypt/options-ssl-nginx.conf ]; then echo "    include /etc/letsencrypt/options-ssl-nginx.conf;"; else echo "    ssl_protocols TLSv1.2 TLSv1.3;"; fi
    if [ -f /etc/letsencrypt/ssl-dhparams.pem ]; then echo "    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"; fi
  else
    printf 'server {\n    listen 80;\n'
  fi
  cat <<NGINX
    server_name $DOMAIN;
    root $WEB/pages;
    index index.html;

    gzip on;
    gzip_types text/css application/javascript text/javascript image/svg+xml;

    # Browsers keep a copy but ask whether it changed, so updates show at once.
    add_header Cache-Control "no-cache" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Content-Security-Policy "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" always;

    location / {
        try_files \$uri \$uri/ =404;
    }

    # An installer never changes once it is published.
    location /downloads/ {
        root $WEB;
        add_header Cache-Control "public, max-age=31536000, immutable";
        add_header X-Content-Type-Options "nosniff" always;
    }

    location = /contact/send {
        limit_req zone=aochat_contact burst=5 nodelay;
        limit_req_status 429;
        client_max_body_size 32k;
        proxy_pass http://127.0.0.1:$CONTACT_PORT;
        proxy_set_header Host \$host;
    }
}
NGINX
}
apply_nginx() {
  local before
  before=$(cat "$CONF" 2>/dev/null || true)
  write_nginx > "$CONF"
  ln -sfn "$CONF" "$LINK"
  if ! nginx -t; then
    if [ -n "$before" ]; then printf '%s\n' "$before" > "$CONF"; else rm -f /etc/nginx/sites-enabled/aochat-site; fi
    echo "nginx did not accept the new settings, so the old ones stay. Your sites are unchanged." >&2
    exit 1
  fi
  systemctl enable --quiet --now nginx
  systemctl reload nginx
}

say "Website address"
apply_nginx
https="It uses HTTPS."
if [ ! -f "$CERT/fullchain.pem" ]; then
  if [ "${SKIP_HTTPS:-}" != 1 ] && getent ahostsv4 "$DOMAIN" >/dev/null; then
    certbot certonly --nginx -d "$DOMAIN" --deploy-hook 'systemctl reload nginx'
    apply_nginx
  else
    https="It has no HTTPS yet. Point $DOMAIN at this server, wait a few minutes, then run this again."
  fi
fi

say "Finished"
echo "$DOMAIN is served from $WEB. $https"
echo "$mail_result"
[ ! -d "$OLD/.git" ] || echo "The old copy of the website in $OLD is not used any more. You can delete it."
if [ -n "$private_key" ]; then
  cat <<KEY

One step is left: give GitHub the key. It is shown only this once.
On GitHub, open the repository's Settings, then Secrets and variables, then Actions,
choose New repository secret, name it DEPLOY_KEY, and paste everything between the lines:

------------------------------------------------------------
server $DOMAIN ${ssh_port:-22}
$(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)
$private_key
------------------------------------------------------------
KEY
fi
