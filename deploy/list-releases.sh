#!/usr/bin/env bash
# Prints the published releases as JSON, for deploy/build-site.mjs:
#   [{ "version", "date", "file", "asset", "url", "size", "sha256" }]
# The SHA-256 is the digest GitHub keeps for each installer. Needs gh and jq.
#
#   bash deploy/list-releases.sh [owner/repository]
set -euo pipefail
repo=${1:-${GITHUB_REPOSITORY:-Nexstrides/aochat}}

gh api --paginate "repos/$repo/releases" | jq -s '
  [add[] | select((.draft or .prerelease) | not)
    | (.tag_name | ltrimstr("v")) as $version
    | (.assets | map(select(.name | endswith(".exe"))) | first) as $asset
    | select($asset)
    | { version: $version, date: .published_at, file: "AOChat-Setup-\($version).exe", asset: $asset.name,
        url: $asset.browser_download_url, size: $asset.size, sha256: ($asset.digest | ltrimstr("sha256:")) }]
'
