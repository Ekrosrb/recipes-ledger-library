#!/usr/bin/env bash
# Update your library storage to a released version of these scripts. Your secrets are never touched.
# Run it in Cloud Shell, in your copy of this repo.
#
#   ./update.sh <project-id> <tag>      for example: ./update.sh family-recipes-2817 v0.4.1
set -euo pipefail

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")"
  # shellcheck source=infra/lib.sh
  source infra/lib.sh
  local project=${1:-} tag=${2:-}
  if [ -z "$project" ] || [ -z "$tag" ] || [ "$#" -gt 2 ]; then
    die "usage: ./update.sh <project-id> <tag>   for example: ./update.sh family-recipes-2817 v0.4.1"
  fi
  require_project_id "$project"
  [[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || die "A tag looks like v0.4.1."
  git rev-parse --git-dir >/dev/null 2>&1 || die "This is not a git copy of the repo. Clone it again, see the guide: $GUIDE_URL"
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    die "This copy has changes that are not committed. Undo them (git checkout .) and run again."
  fi
  git fetch --tags --quiet origin || die "Could not reach GitHub. Check the connection and run again."
  git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1 ||
    die "Tag $tag does not exist on GitHub. See the Releases page of this repo."
  git checkout --quiet --detach "$tag"
  say "Now on $tag. Running its setup.sh --update."
  rm -f "$LOG"
  # exec: the new version's setup.sh runs, not the old one.
  exec ./setup.sh "$project" --update
}

main "$@"
