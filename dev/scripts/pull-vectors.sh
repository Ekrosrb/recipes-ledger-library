#!/usr/bin/env bash
# Copy the golden vectors from a local checkout of the app repo, offline (read-only git on the app repo).
# usage: scripts/pull-vectors.sh <app-checkout> <ref>
set -euo pipefail
app=${1:?usage: pull-vectors.sh <app-checkout> <ref>}
ref=${2:?usage: pull-vectors.sh <app-checkout> <ref>}
root=$(cd "$(dirname "$0")/.." && pwd)
src=formats/src/test/resources
domainSrc=domain/src/test/resources
remoteSrc=remote/src/test/resources
commit=$(git -C "$app" rev-parse --verify "$ref^{commit}")

# dev/vectors/keys/ and vectors/session/v1/uid.json are authored in this repo: leave them alone.
# Nothing is deleted until everything has been read from the app commit.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$app" archive "$commit" "$src/sync/v1" "$src/crypto/v1" "$domainSrc/membership/v1" "$remoteSrc/session/v1/nonce.json" |
  tar -x -C "$tmp" --strip-components=4
rm -rf "$root/vectors/sync" "$root/vectors/crypto" "$root/vectors/membership" "$root/vectors/session/v1/nonce.json"
mkdir -p "$root/vectors/session/v1"
cp -R "$tmp"/. "$root/vectors/"
sha() { sha256sum "$1" | cut -d' ' -f1; }
cat > "$root/vectors/SOURCE.json" <<JSON
{
  "app": "Ekrosrb/recipes-ledger",
  "ref": "$ref",
  "commit": "$commit",
  "copiedAt": "$(date -u +%F)",
  "manifests": {
    "sync": "$(sha "$root/vectors/sync/v1/manifest.json")",
    "crypto": "$(sha "$root/vectors/crypto/v1/manifest.json")",
    "membership": "$(sha "$root/vectors/membership/v1/manifest.json")",
    "session": "$(sha "$root/vectors/session/v1/nonce.json")"
  }
}
JSON
echo "vectors copied from $commit"
