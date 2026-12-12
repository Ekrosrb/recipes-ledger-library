#!/usr/bin/env bash
# Delete your library storage. Run it in Cloud Shell.
#
#   ./uninstall.sh <project-id>                  deletes the whole Google project
#   ./uninstall.sh <project-id> --keep-project   removes the data and paid parts, keeps the project and the free parts (for a test project you reuse)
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

# ---------- --keep-project ----------

bucket_exists() {
  local names
  names=$(gcloud storage buckets list --project="$PROJECT" --format='value(name)') ||
    die "Could not list the storage buckets of $PROJECT."
  grep -qxF "$1" <<<"$names"
}

# must "what failed" command...  Runs quietly; on a failure shows the last lines and stops.
must() {
  local why=$1
  shift
  "$@" >"$LOG" 2>&1 || {
    tail -n 20 "$LOG" >&2
    die "$why The lines above say why. Run ./uninstall.sh $PROJECT --keep-project again."
  }
}

# The region is read from the database. If the database is already gone (a re-run), from the Terraform state.
find_region() {
  if [ -n "$REGION" ]; then return 0; fi
  if bucket_exists "$STATE_BUCKET"; then
    install_terraform
    tf_init
    REGION=$(tf output -raw region 2>/dev/null) || REGION=''
  fi
  if [ -z "$REGION" ]; then
    REGION=$DEFAULT_REGION
    warn "Could not find the region of the data. Using $REGION."
  fi
}

show_plan() {
  cat <<TEXT
This removes the data and the paid parts of what setup.sh made in $PROJECT ($REGION). The project stays.

Removed:
  - the function rl, its build images and its build buckets
  - the Firestore database: every shared library, member and photo, and config/server
  - the two secrets (RL_KEK, RL_UID_KEY)
  - the budget alerts

Stays (all free, so ./setup.sh can run again at once):
  - the project and its billing link
  - the enabled APIs and the Firebase link
  - the API key rl-android and the Firebase Android app
  - Firebase Authentication with its user records (a random-looking id and sign-in times; no email, no name)
  - the service account rl-api and its roles
  - the Terraform state bucket gs://$STATE_BUCKET and the state

Phones keep their own copy of each library. The backup string is of no use after this.

TEXT
}

step_function() {
  local found result=none
  found=$(gcloud functions list --regions="$REGION" --project="$PROJECT" --format='value(name)') ||
    die "Could not list the functions of $PROJECT."
  if grep -q '/functions/rl$' <<<"$found"; then
    must "Could not delete the function rl." gcloud functions delete rl --region="$REGION" --project="$PROJECT" --quiet
    result=deleted
  fi
  step_done "Function rl" "${result/none/already gone}"
}

# The build images (Artifact Registry gcf-artifacts) and the buckets the deploy made cost money if left.
step_build_leftovers() {
  local repos names name count=0
  repos=$(gcloud artifacts repositories list --location="$REGION" --project="$PROJECT" --format='value(name)') ||
    die "Could not list the Artifact Registry repositories of $PROJECT."
  if grep -q '/repositories/gcf-artifacts$' <<<"$repos"; then
    must "Could not delete the build images." gcloud artifacts repositories delete gcf-artifacts --location="$REGION" --project="$PROJECT" --quiet
    count=$((count + 1))
  fi
  names=$(gcloud storage buckets list --project="$PROJECT" --format='value(name)') ||
    die "Could not list the storage buckets of $PROJECT."
  while read -r name; do
    case $name in
      gcf-v2-sources-* | gcf-v2-uploads-*)
        must "Could not delete the bucket $name." gcloud storage rm --recursive --all-versions "gs://$name"
        count=$((count + 1))
        ;;
    esac
  done <<<"$names"
  step_done "Build images and buckets" "$count deleted"
}

# Delete protection first, then the delete. This removes all library data.
step_firestore() {
  local found result=none
  found=$(gcloud firestore databases list --project="$PROJECT" --format='value(name)') ||
    die "Could not list the Firestore databases of $PROJECT."
  if grep -q '/databases/(default)$' <<<"$found"; then
    must "Could not turn off delete protection." gcloud firestore databases update --database='(default)' --no-delete-protection --project="$PROJECT"
    must "Could not delete the database." gcloud firestore databases delete --database='(default)' --project="$PROJECT" --quiet
    result=deleted
  fi
  step_done "Firestore database" "${result/none/already gone}"
}

# Terraform removes the secrets and the budget. The database is only dropped from the state, so the next
# setup makes it again. The secrets are protected: -var teardown=true switches that off first.
step_terraform_destroy() {
  local state targets=()
  if ! bucket_exists "$STATE_BUCKET"; then
    step_done "Secrets and budget" "no state, nothing to remove"
    return 0
  fi
  install_terraform
  tf_init
  # A failed read must stop here: an empty list would skip the removal and still say "removed".
  state=$(tf state list 2>"$LOG") || {
    tail -n 20 "$LOG" >&2
    die "Could not read the Terraform state. The lines above say why. Run ./uninstall.sh $PROJECT --keep-project again."
  }
  if grep -qxF google_firestore_database.default <<<"$state"; then
    must "Could not update the Terraform state." tf state rm google_firestore_database.default
  fi
  # Only what is still in the state: -target on a resource that is gone would make it again.
  if grep -qF google_secret_manager_secret.secret <<<"$state"; then
    must "Could not switch off the protection of the secrets." \
      tf apply -input=false -auto-approve "${TF_VARS[@]}" -var teardown=true -target=google_secret_manager_secret.secret
    targets+=(-target=google_secret_manager_secret.secret)
  fi
  if grep -qxF google_billing_budget.alert <<<"$state"; then targets+=(-target=google_billing_budget.alert); fi
  if [ "${#targets[@]}" -eq 0 ]; then
    step_done "Secrets and budget" "already gone"
    return 0
  fi
  must "Terraform could not remove the secrets and the budget." \
    tf destroy -input=false -auto-approve "${TF_VARS[@]}" -var teardown=true "${targets[@]}"
  # Check the result instead of trusting it.
  state=$(tf state list 2>"$LOG") || die "Could not read the Terraform state after the removal. Run again."
  if grep -qE '^(google_secret_manager_secret\.secret|google_billing_budget\.alert)' <<<"$state"; then
    die "Terraform still lists the secrets or the budget. Run ./uninstall.sh $PROJECT --keep-project again."
  fi
  step_done "Secrets and budget" removed
}

step_budgets() {
  delete_budgets
  step_done "Spend cap budget" removed
}

keep_project() {
  load_context
  check_options
  STATE_BUCKET="$PROJECT-tfstate"
  find_region
  set_tf_vars
  show_plan
  ask "Type the project id to remove all of this: "
  [ "$ANSWER" = "$PROJECT" ] || die "That is not the project id. Nothing was removed."
  begin_steps 5
  step_function
  step_build_leftovers
  step_firestore
  step_terraform_destroy
  step_budgets
  cat <<TEXT

Done. The project $PROJECT is still there, with nothing in it that costs money.
Run ./setup.sh $PROJECT to set it up again.
A new setup makes new secrets and a new backup string. If it says the database can't be created yet,
wait a few minutes: Google needs a little time after a database is deleted.
TEXT
}

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")"
  # shellcheck source=infra/lib.sh
  source infra/lib.sh
  trap 'rm -f "$LOG"' EXIT
  PROJECT=${1:-}
  KEEP_PROJECT=no
  case "${2:-}" in
    '') ;;
    --keep-project) KEEP_PROJECT=yes ;;
    *) die "usage: ./uninstall.sh <project-id> [--keep-project]" ;;
  esac
  if [ -z "$PROJECT" ] || [ "$#" -gt 2 ]; then die "usage: ./uninstall.sh <project-id> [--keep-project]"; fi
  require_project_id "$PROJECT"
  check_environment
  gcloud projects describe "$PROJECT" >/dev/null 2>&1 ||
    die "Project $PROJECT was not found, or you can't see it."
  if [ "$KEEP_PROJECT" = yes ]; then
    keep_project
    return 0
  fi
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
