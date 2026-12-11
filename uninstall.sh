#!/usr/bin/env bash
# Delete your library storage: the whole Google project. Run it in Cloud Shell.
#
#   ./uninstall.sh <project-id>
set -euo pipefail

delete_budgets() {
  local billing names name display
  billing=$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)' 2>/dev/null | sed 's#^billingAccounts/##' || true)
  if [ -z "$billing" ]; then return 0; fi
  # The budget alerts belong to the billing account, not to the project, so deleting the project would leave them.
  names=$(gcloud billing budgets list --billing-account="$billing" --format='value(name,displayName)' 2>/dev/null || true)
  while IFS=$'\t' read -r name display; do
    case $display in
      "Recipe Ledger $PROJECT" | "Recipe Ledger spend cap $PROJECT")
        gcloud billing budgets delete "${name##*/}" --billing-account="$billing" >/dev/null ||
          warn "Could not delete the budget \"$display\". Delete it in the console: https://console.cloud.google.com/billing"
        ;;
    esac
  done <<<"$names"
}

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")"
  # shellcheck source=/dev/null
  source infra/lib.sh
  trap 'rm -f "$LOG"' EXIT
  PROJECT=${1:-}
  if [ -z "$PROJECT" ] || [ "$#" -gt 1 ]; then die "usage: ./uninstall.sh <project-id>"; fi
  require_project_id "$PROJECT"
  check_environment
  gcloud projects describe "$PROJECT" >/dev/null 2>&1 ||
    die "Project $PROJECT was not found, or you can't see it."
  cat <<TEXT
This deletes the whole project $PROJECT:
  - every shared library, member and photo stored in it
  - the secrets, the function and the Terraform state
Phones keep their own copy of each library. The backup string is of no use after this.
Google keeps a deleted project for 30 days. After that it is gone for good.

TEXT
  ask "Type the project id again to delete everything: "
  [ "$ANSWER" = "$PROJECT" ] || die "That is not the project id. Nothing was deleted."
  delete_budgets
  gcloud projects delete "$PROJECT" --quiet
  say "Deleted. Google keeps it 30 days; to undo: gcloud projects undelete $PROJECT. After that it is gone."
}

main "$@"
