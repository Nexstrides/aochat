#!/usr/bin/env bash
# Sets up only the website's contact form, on a server whose nginx already serves the
# AOChat website: the contact.py service, and the one address in nginx the form sends
# to. Use it on a server that still runs the first setup (the aochat-site timer);
# setup-server.sh does all of this as part of the full setup. Nothing else changes:
# not the pages, the timer or the rest of the nginx site.
# Needs contact.py next to it. Run as root. Safe to run again.
set -euo pipefail

DOMAIN="${DOMAIN:-aochat.nexstrides.org}"
MAILBOX="${MAILBOX:-it@nexstrides.org}"            # the mailbox that sends the contact form's messages
CONTACT_TO="${CONTACT_TO:-it@nexstrides.com}"      # where they go
SMTP_HOST="${SMTP_HOST:-mail.privateemail.com}"

CONTACT_PORT=4710
PASSWORD=/etc/aochat/contact-password
MARK="# The contact form, added by setup-contact.sh."

here=$(cd "$(dirname "$0")" && pwd)
say() { printf '\n== %s\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Please run this with sudo." >&2; exit 1; }
[ -f "$here/contact.py" ] || { echo "Please copy contact.py into the same folder as this script." >&2; exit 1; }
for program in nginx python3 curl; do
  command -v "$program" >/dev/null || { echo "This needs $program, which is not installed." >&2; exit 1; }
done

say "Finding the website in nginx"
name=${DOMAIN//./\\.}
mapfile -t sites < <(grep -RlE "^[[:space:]]*server_name[[:space:]]+([^;]*[[:space:]])?${name}[[:space:];]" /etc/nginx/sites-enabled 2>/dev/null || true)
if [ "${#sites[@]}" -ne 1 ]; then
  printf 'Expected one nginx site for %s in /etc/nginx/sites-enabled, found %s.\n' "$DOMAIN" "${#sites[@]}" >&2
  exit 1
fi
CONF=$(readlink -f "${sites[0]}")
echo "$DOMAIN is served by $CONF"
if grep -qF "Written by setup-server.sh" "$CONF"; then
  echo "setup-server.sh wrote that site, so it already has the contact form. Run setup-server.sh again instead." >&2
  exit 1
fi

say "Contact form"
install -d -m 700 /etc/aochat
install -D -m 755 "$here/contact.py" /usr/local/lib/aochat/contact.py
[ -f "$PASSWORD" ] || install -m 600 /dev/null "$PASSWORD"
if [ -t 0 ]; then
  if [ -s "$PASSWORD" ]; then hint="press Enter to keep the saved one"; else hint="press Enter to do this later"; fi
  echo "Messages are sent from $MAILBOX to $CONTACT_TO, so this needs the password of $MAILBOX."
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
    if CONTACT_TO="$CONTACT_TO" SMTP_USER="$MAILBOX" SMTP_HOST="$SMTP_HOST" SMTP_PORT="$port" python3 /usr/local/lib/aochat/contact.py --test; then
      smtp_port=$port
      mail_result="The contact form works. A test email is on its way to $CONTACT_TO."
      break
    fi
  done
fi
# The same service as setup-server.sh makes: keep the two in step.
cat > /etc/systemd/system/aochat-contact.service <<UNIT
[Unit]
Description=AOChat contact form
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=/usr/bin/python3 /usr/local/lib/aochat/contact.py
Environment=CONTACT_SITE=https://$DOMAIN CONTACT_TO=$CONTACT_TO CONTACT_PORT=$CONTACT_PORT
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

say "The form's address in nginx"
# Adds, once: the limit on messages per visitor, the address the form posts to, and
# the page policy's permission for the contact page to send there. The rest of the
# file stays as it is.
backup=$(mktemp)
trap 'rm -f "$backup"' EXIT
cp "$CONF" "$backup"
python3 -I - "$CONF" "$CONTACT_PORT" "$MARK" <<'PY'
import re
import sys

path, port, mark = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(path, encoding="utf-8").read()
changed = []

zone = "limit_req_zone $binary_remote_addr zone=aochat_contact:1m rate=6r/m;"
if "zone=aochat_contact:" not in text:
    text = f"{mark}\n{zone}\n\n{text}"
    changed.append("the limit of six messages a minute per visitor")

if not re.search(r"^\s*location\s*=\s*/contact/send\s*\{", text, re.M):
    roots = list(re.finditer(r"^([ \t]*)location\s+/\s*\{", text, re.M))
    if len(roots) != 1:
        sys.exit(f"Expected one 'location / {{' in {path}, found {len(roots)}, so the form's address was not added.")
    pad = roots[0].group(1) or "    "
    block = "\n".join(
        pad + line if line else line
        for line in [
            mark,
            "location = /contact/send {",
            "    limit_req zone=aochat_contact burst=5 nodelay;",
            "    limit_req_status 429;",
            "    client_max_body_size 32k;",
            f"    proxy_pass http://127.0.0.1:{port};",
            "    proxy_set_header Host $host;",
            "}",
            "",
            "",
        ]
    )
    at = roots[0].start()
    text = text[:at] + block + text[at:]
    changed.append("POST /contact/send, passed to the contact form")


def allow_self(header):
    def fix(match):
        name, sources = match.group(1), match.group(2).split()
        if name == "form-action" and sources == ["'none'"]:
            sources = []
        if "'self'" not in sources:
            sources.insert(0, "'self'")
        return f"{name} {' '.join(sources)}"

    return re.sub(r"\b(connect-src|form-action)\s+([^;\"']*(?:'[^']*'[^;\"']*)*)", fix, header)


lines = text.split("\n")
for i, line in enumerate(lines):
    if "Content-Security-Policy" in line and "add_header" in line:
        fixed = allow_self(line)
        if fixed != line:
            lines[i] = fixed
            changed.append("the page policy lets pages send forms and requests to the site itself")
text = "\n".join(lines)

open(path, "w", encoding="utf-8").write(text)
print("Added " + "; ".join(dict.fromkeys(changed)) + "." if changed else "Already set up.")
PY
if ! nginx -t; then
  cp "$backup" "$CONF"
  echo "nginx did not accept the new settings, so the old ones stay. Your sites are unchanged." >&2
  exit 1
fi
systemctl reload nginx

say "Checking the form's address"
# A message from another site is refused, so this sends no email.
if grep -qE '^[[:space:]]*listen[[:space:]]+443' "$CONF"; then scheme=https; port=443; else scheme=http; port=80; fi
# Wait for the service first, so the check uses up only one of the visitor limit's messages.
for _ in $(seq 20); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$CONTACT_PORT/" || true)" = 000 ] || break
  sleep 0.5
done
status=$(curl -s -o /dev/null -w '%{http_code}' --resolve "$DOMAIN:$port:127.0.0.1" -H 'Accept: application/json' -H 'Origin: https://check.invalid' --data 'email=' "$scheme://$DOMAIN/contact/send" || true)
if [ "$status" = 403 ]; then
  form_result="nginx passes the form to the contact form service."
else
  form_result="The form's address answered $status instead of 403. See: journalctl -u aochat-contact"
fi

say "Finished"
echo "$form_result"
echo "$mail_result"
echo "On this server, journalctl -u aochat-contact shows whether messages were sent."
