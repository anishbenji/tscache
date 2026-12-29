#!/usr/bin/env bash
# Installs or updates Tinka (TINKA.md) at the release tinka/pinned.sha256 names.
#
# tinka/setup.mjs alone takes the newest release and checks it only against a
# checksum from that release, which a hijacked repository would replace too.
#
# The boards link to private files and this repository is public, so nothing is
# installed unless git ignores them first. The rules go in the clone's own
# exclude file: .gitignore covers only the branches that have it.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

exclude=$(git rev-parse --git-path info/exclude)
mkdir -p "$(dirname "$exclude")"
for rule in /design/boards/ /tinka/app/ /tinka/local/ '/tinka/.app.*'; do
  grep -qxF -- "$rule" "$exclude" 2>/dev/null || printf '\n%s\n' "$rule" >>"$exclude"
done

read -r _ zip <tinka/pinned.sha256
tag=${zip#tinka-}
tag=${tag%.zip}
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
curl -fsSL -o "$dir/$zip" "https://github.com/bladnman/tinka/releases/download/$tag/$zip"
bun tinka/setup.mjs --zip "$dir/$zip" --checksum tinka/pinned.sha256
