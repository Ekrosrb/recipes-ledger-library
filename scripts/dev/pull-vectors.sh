#!/usr/bin/env bash
# Copy the golden vectors from a local checkout of the app repo, offline (read-only git on the app repo).
# usage: scripts/dev/pull-vectors.sh <app-checkout> <ref>
set -euo pipefail
app=${1:?usage: pull-vectors.sh <app-checkout> <ref>}
ref=${2:?usage: pull-vectors.sh <app-checkout> <ref>}
root=$(cd "$(dirname "$0")/../.." && pwd)
src=formats/src/test/resources
domainSrc=domain/src/test/resources
commit=$(git -C "$app" rev-parse --verify "$ref^{commit}")

# vectors/keys/ is authored in this repo (scripts/dev/gen-key-vectors.ts): leave it alone
rm -rf "$root/vectors/sync" "$root/vectors/crypto" "$root/vectors/membership"
mkdir -p "$root/vectors"
git -C "$app" archive "$commit" "$src/sync/v1" "$src/crypto/v1" "$domainSrc/membership/v1" | tar -x -C "$root/vectors" --strip-components=4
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
    "membership": "$(sha "$root/vectors/membership/v1/manifest.json")"
  }
}
JSON
echo "vectors copied from $commit"
