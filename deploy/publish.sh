#!/usr/bin/env bash
# Sends the website and any missing installers to the server. Run by GitHub Actions.
#
#   DEPLOY_KEY  the text setup-server.sh printed
#   GH_TOKEN    lets gh read the releases of GITHUB_REPOSITORY
#   SITE_URL    where the website is, if not https://<server>
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DEPLOY_KEY:?}" "${GITHUB_REPOSITORY:?}"

work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT

# One line "server NAME PORT", one with the server's own key, then our private key.
secret=$(tr -d '\r' <<<"$DEPLOY_KEY" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
read -r _ server port <<<"$(grep '^server ' <<<"$secret")"
host_key=$(grep '^ssh-' <<<"$secret")
(umask 077; sed -n '/^-----BEGIN/,/^-----END/p' <<<"$secret" > "$work/key")
if [ "$port" = 22 ]; then name=$server; else name="[$server]:$port"; fi
echo "$name $host_key" > "$work/known_hosts"
export RSYNC_RSH="ssh -p $port -i $work/key -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$work/known_hosts -o ConnectTimeout=30 -o ServerAliveInterval=15"
to=aochat-site@$server
url=${SITE_URL:-https://$server}

gh api --paginate "repos/$GITHUB_REPOSITORY/releases" | jq -s '
  [add[] | select((.draft or .prerelease) | not)
    | (.tag_name | ltrimstr("v")) as $version
    | (.assets | map(select(.name | endswith(".exe"))) | first) as $asset
    | select($asset)
    | { version: $version, date: .published_at, file: "AOChat-Setup-\($version).exe", asset: $asset.name, size: $asset.size, sha256: ($asset.digest | ltrimstr("sha256:")) }]
' > "$work/releases.json"

# Installers first, so the pages never offer one that is not there yet.
size_on_server() {
  curl -sSI --max-time 30 "$url/downloads/$1" | tr -d '\r' | awk '/^HTTP/ { ok = $2 == 200 } tolower($1) == "content-length:" { n = $2 } END { if (ok) print n }'
}
while IFS=$'\t' read -r version file asset size sha256; do
  if [ "$(size_on_server "$file")" = "$size" ]; then
    echo "$version is on the server"
    continue
  fi
  echo "Sending $version"
  gh release download "v$version" --repo "$GITHUB_REPOSITORY" --pattern "$asset" --output "$work/$file" < /dev/null
  echo "$sha256  $work/$file" | sha256sum --check --quiet
  rsync -t "$work/$file" "$to:downloads/" < /dev/null
done < <(jq -r '.[] | [.version, .file, .asset, .size, .sha256] | @tsv' "$work/releases.json")

node deploy/build-site.mjs "$work/releases.json" "$work/site"
rsync -rt --delete "$work/site/" "$to:pages/"

# See it as a visitor would.
newest=$(sed -n 's|.*href="\(/downloads/[^"]*\)".*|\1|p' "$work/site/index.html" | head -n 1)
curl -fsS --max-time 30 "$url/" > "$work/live.html"
cmp -s "$work/live.html" "$work/site/index.html" || { echo "The website does not show the new page." >&2; exit 1; }
curl -fsSI --max-time 30 "$url$newest" > /dev/null || { echo "The newest installer cannot be downloaded." >&2; exit 1; }
echo "Published at $url"
