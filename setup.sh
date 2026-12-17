#!/usr/bin/env bash
# Recipe Ledger library: set up your own storage in your own Google project. Safe to run again.
# Run it in Cloud Shell (https://shell.cloud.google.com). Guide: https://ekros.org/app/recipe-ledger/developers/
#
#   ./setup.sh <project-id>             first run, and every re-run
#   ./setup.sh <project-id> --check     only the health check; changes nothing
#   ./setup.sh <project-id> --backup    shows the backup string again; changes nothing
#   ./setup.sh <project-id> --restore   as setup, but the secrets come from your backup string
#   ./setup.sh <project-id> --update    used by update.sh: code and infrastructure only, never the secrets
#
# Settings, as environment variables:
#   BUDGET_USD=1       budget alert in dollars (an alert only; it does not stop spending)
#   SPEND_CAP_USD=5    spend cap in dollars; 0 turns the spend cap off
#   REGION=...         skip the region question (ignored when the project already has its database)
#   RL_WEB_CLIENT_ID, RL_ANDROID_CLIENT_IDS   your own Google sign-in clients, for a fork of the app (otherwise the Recipe Ledger app's)
set -euo pipefail

usage() {
  printf 'usage: ./setup.sh <project-id> [--check | --backup | --restore]\n' >&2
  exit 1
}

on_exit() {
  local code=$?
  rm -f "$LOG"
  if [ "$code" -ne 0 ] && [ -n "${BACKUP_STRING:-}" ]; then
    printf '\nYour secrets were made, but setup did not finish, so the backup string was not shown.\n' >&2
    printf 'To see it: ./setup.sh %s --backup\n' "$PROJECT" >&2
  fi
}

header() {
  say "Recipe Ledger library · $1 · runbook $RUNBOOK_VERSION · project $PROJECT${REGION:+ · $REGION}"
}

# ---------- steps ----------

step_checks() {
  check_firebase_login
  step_done "Checks" ok
}

step_project() {
  local note=exists existing
  if ! gcloud projects describe "$PROJECT" >/dev/null 2>&1; then
    yes_no "Project $PROJECT doesn't exist. Create it? [y/N] " ||
      die "Nothing was created. Give the id of an existing project, or answer y to create this one."
    gcloud projects create "$PROJECT" --name="Recipe Ledger" >/dev/null ||
      die "That project id is taken. Pick another."
    note=created
  fi
  link_billing
  gcloud services enable serviceusage.googleapis.com cloudresourcemanager.googleapis.com \
    storage.googleapis.com cloudbilling.googleapis.com --project="$PROJECT" >/dev/null
  existing=$(existing_region)
  if [ -n "$existing" ]; then REGION=$existing; fi
  choose_region
  step_done "Project and billing" "$note, billing $BILLING_NOTE"
}

# Sets BILLING and BILLING_NOTE. Asks only if there is more than one open billing account.
link_billing() {
  local accounts count n line
  if [ "$(gcloud billing projects describe "$PROJECT" --format='value(billingEnabled)' 2>/dev/null || true)" = True ]; then
    BILLING=$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)' | sed 's#^billingAccounts/##')
    BILLING_NOTE="already linked"
    return 0
  fi
  accounts=$(gcloud billing accounts list --filter=open=true --format='value(name,displayName)' 2>/dev/null || true)
  count=$(printf '%s\n' "$accounts" | grep -c . || true)
  if [ "$count" -eq 0 ]; then
    die "No billing account. Create one: https://console.cloud.google.com/billing, then run again."
  fi
  n=1
  if [ "$count" -gt 1 ]; then
    say "Billing accounts:"
    printf '%s\n' "$accounts" | awk -F'\t' '{ sub("^billingAccounts/", "", $1); printf "  [%d] %s (%s)\n", NR, $2, $1 }'
    ask "Billing account [1]: "
    n=${ANSWER:-1}
    if [[ ! $n =~ ^[0-9]+$ ]] || [ "$n" -lt 1 ] || [ "$n" -gt "$count" ]; then
      die "Pick a number from the list."
    fi
  fi
  line=$(printf '%s\n' "$accounts" | sed -n "${n}p")
  BILLING=$(printf '%s' "$line" | cut -f1 | sed 's#^billingAccounts/##')
  gcloud billing projects link "$PROJECT" --billing-account="$BILLING" >/dev/null ||
    die "Could not link billing. You need the Billing Account User role on that account."
  BILLING_NOTE=linked
}

step_bucket() {
  local note=kept
  if ! gcloud storage buckets describe "gs://$STATE_BUCKET" --project="$PROJECT" >/dev/null 2>&1; then
    gcloud storage buckets create "gs://$STATE_BUCKET" --project="$PROJECT" --location="$STATE_LOCATION" \
      --default-storage-class=STANDARD --uniform-bucket-level-access --public-access-prevention >/dev/null
    note=created
  fi
  gcloud storage buckets update "gs://$STATE_BUCKET" --versioning >/dev/null
  step_done "Terraform state bucket" "$note gs://$STATE_BUCKET"
}

step_terraform() {
  install_terraform
  step_done "Terraform $TERRAFORM_VERSION" "$TERRAFORM_RESULT"
}

# Authentication that was turned on in the console is not in the Terraform state yet. Making it again could fail.
adopt_auth() {
  local state
  if ! auth_is_on; then return 0; fi
  state=$(tf state list 2>/dev/null) || state=''
  if grep -qxF google_identity_platform_config.auth <<<"$state"; then return 0; fi
  tf import -input=false "${TF_VARS[@]}" google_identity_platform_config.auth "$PROJECT" >"$LOG" 2>&1 || {
    tail -n 20 "$LOG" >&2
    die "Firebase Authentication is already on in this project, but Terraform could not take it over (see above)."
  }
}

step_infra() {
  local summary
  tf_init
  adopt_auth
  if ! tf_apply; then
    say "        Terraform stopped. Google may still be turning services on. Waiting 60 seconds, then trying once more."
    sleep 60
    tf_apply || explain_terraform_failure
  fi
  summary=$(sed -n 's/^Apply complete! Resources: \([0-9]*\) added, \([0-9]*\) changed.*/\1 added, \2 changed/p' "$LOG")
  APP_ID=$(tf output -raw app_id) || die "Could not read the app id from Terraform."
  API_KEY=$(tf output -raw api_key) || die "Could not read the API key from Terraform."
  step_done "Infrastructure (terraform apply)" "${summary:-done}"
}

# Both secrets exist, or neither. A new project gets new ones (or the ones in your backup string, with --restore).
step_secrets() {
  local have_uid=no have_kek=no result
  build_tool
  if secret_ready RL_UID_KEY; then have_uid=yes; fi
  if secret_ready RL_KEK; then have_kek=yes; fi
  if [ "$have_uid" != "$have_kek" ]; then
    if [ "$MODE" = restore ]; then
      die "Only one of the two secrets exists in this project, so it can't be restored safely. Use a new project."
    fi
    die "Only one of the two secrets exists. Run ./setup.sh $PROJECT --restore with your backup string."
  fi
  if [ "$have_uid" = yes ]; then
    if [ "$MODE" = restore ]; then check_backup_matches; fi
    result="kept RL_KEK, RL_UID_KEY"
  else
    make_secrets
    result="made RL_KEK, RL_UID_KEY"
  fi
  fingerprints || die "Could not read the secrets back."
  sync_server_fps
  step_done "Secrets" "$result"
}

# Asks for the backup string (hidden) and prints the two secrets as JSON on stdout.
decode_backup_input() {
  ask_secret "Backup string (starts with RLB1-): "
  printf '%s' "$ANSWER" | tool backup-decode || die "That is not a valid backup string. Check it and run again."
}

# --restore on a project that has its secrets: they must be the ones in the backup string.
check_backup_matches() {
  local decoded uid_fp kek_fp
  decoded=$(decode_backup_input)
  uid_fp=$(printf '%s' "$decoded" | jq -r .uid | tool fp uid)
  kek_fp=$(printf '%s' "$decoded" | jq -r .kek | tool fp kek)
  decoded=''
  fingerprints || die "Could not read the secrets."
  if [ "$uid_fp" != "$UID_FP" ] || [ "$kek_fp" != "$KEK_FP" ]; then
    die "The secrets in this project are not the ones in your backup string. They were not changed."
  fi
}

make_secrets() {
  local decoded uid kek
  if [ "$MODE" = restore ]; then
    decoded=$(decode_backup_input)
    uid=$(printf '%s' "$decoded" | jq -r .uid)
    kek=$(printf '%s' "$decoded" | jq -r .kek)
    decoded=''
  else
    uid=$(tool new-secret uid)
    kek=$(tool new-secret kek)
  fi
  printf '%s' "$uid" | secret_add RL_UID_KEY || die "Could not add the secret RL_UID_KEY."
  if ! printf '%s' "$kek" | secret_add RL_KEK; then
    gcloud secrets versions destroy 1 --secret=RL_UID_KEY --project="$PROJECT" --quiet >/dev/null 2>&1 || true
    die "Could not add the secret RL_KEK. Nothing was kept. Run again."
  fi
  if [ "$MODE" != restore ]; then
    BACKUP_STRING=$(printf '{"uid":"%s","kek":"%s"}' "$uid" "$kek" | tool backup-encode)
  fi
}

# config/server holds the fingerprints. Written once; a different value means these are not this project's secrets.
sync_server_fps() {
  local rc=0 body
  read_server_fps || rc=$?
  case $rc in
    0)
      if [ "$SERVER_UID_FP" != "$UID_FP" ] || [ "$SERVER_KEK_FP" != "$KEK_FP" ]; then
        die "The secrets don't match this project's data. Don't continue. Run --restore with the right backup string."
      fi
      ;;
    1)
      body=$(jq -n --arg u "$UID_FP" --arg k "$KEK_FP" '{fields: {uidKeyFp: {stringValue: $u}, kekFp: {stringValue: $k}}}')
      gapi PATCH "$(doc_base)/config/server?currentDocument.exists=false" "$body"
      if [ "$API_CODE" != 200 ] && [ "$API_CODE" != 409 ]; then
        die "Could not write config/server (HTTP $API_CODE). Run again."
      fi
      ;;
    *)
      die "Could not read config/server (HTTP $API_CODE). Run again."
      ;;
  esac
}

# The CLI reads functions/.env.<project-id> for this project only. Git ignores it. All values are always
# written, with the function's service account: in non-interactive mode the CLI does not fall back to the
# defaults in functions/src/index.ts. The sign-in clients are the app's, or yours: RL_WEB_CLIENT_ID and
# RL_ANDROID_CLIENT_IDS (comma list) replace them.
write_region_env() {
  local clients
  build_tool
  clients=$(tool client-ids) || die "The sign-in client ids are not valid (see above). Fix RL_WEB_CLIENT_ID / RL_ANDROID_CLIENT_IDS, or unset them."
  [[ $clients == WEB_CLIENT_ID=*$'\n'ANDROID_CLIENT_IDS=* ]] || die "Could not read the sign-in client ids."
  {
    printf 'REGION=%s\nMAX_INSTANCES=%s\nSERVICE_ACCOUNT=%s\n' "$REGION" "$FUNCTION_MAX_INSTANCES" \
      "rl-api@$PROJECT.iam.gserviceaccount.com"
    printf '%s\n' "$clients"
  } >"$ROOT/functions/.env.$PROJECT"
}

step_deploy() {
  write_region_env
  say "        Deploying rules, indexes and the function. The first time this takes 3-5 minutes."
  if ! "${FIREBASE[@]}" deploy --only firestore:rules,firestore:indexes,functions \
    --project "$PROJECT" --non-interactive --force >"$LOG" 2>&1; then
    tail -n 40 "$LOG" >&2
    die "Deploy failed. The lines above say why. Run again; if it repeats, open an issue with the output (no secrets in it)."
  fi
  step_done "Rules, indexes, function (firebase)" deployed
}

# The function's build images pile up in Artifact Registry; keep one day of them.
step_cleanup() {
  if ! "${FIREBASE[@]}" functions:artifacts:setpolicy --location "$REGION" --days 1 --force \
    --project "$PROJECT" --non-interactive >"$LOG" 2>&1; then
    "${FIREBASE[@]}" functions:artifacts:setpolicy --location "$REGION" --days 1 \
      --project "$PROJECT" --non-interactive >"$LOG" 2>&1 || {
      tail -n 20 "$LOG" >&2
      die "Could not set the cleanup policy for old build images. The lines above say why."
    }
  fi
  step_done "Old build images" "delete after 1 day"
}

# A new creator code each run. The app sends it once with "create library"; the function checks its hash.
step_creator_code() {
  local made hash now expires body
  made=$(tool creator-code)
  CREATOR_CODE=$(printf '%s' "$made" | jq -r .code)
  hash=$(printf '%s' "$made" | jq -r .hash)
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  expires=$(date -u -d '7 days' +%Y-%m-%dT%H:%M:%SZ)
  body=$(jq -n --arg c "$now" --arg e "$expires" '{fields: {createdAt: {timestampValue: $c}, expiresAt: {timestampValue: $e}}}')
  gapi PATCH "$(doc_base)/creatorCodes/$hash" "$body"
  [ "$API_CODE" = 200 ] || die "Could not write the creator code (HTTP $API_CODE). Run again."
  step_done "Creator code" "valid until $(date -u -d '7 days' +%F), works once"
}

step_health() {
  run_health_checks
  step_done "Health check" "$HEALTH_RESULT"
}

# ---------- what the admin sees at the end ----------

show_backup() {
  local backup
  backup=$(backup_string) || die "Could not make the backup string."
  say ""
  say "=== BACKUP STRING — shown once. Save it in your password manager now. ==="
  say "$backup"
  say "Fingerprints (safe to share): uid $UID_FP · kek $KEK_FP"
  say "Without this string a lost secret can't be brought back. Never paste it in an issue or a chat."
}

wait_for_saved() {
  while true; do
    ask "Type SAVED after you put the backup string in your password manager: "
    if [ "$ANSWER" = SAVED ]; then return 0; fi
  done
}

# qrencode draws the QR code. Cloud Shell does not have it and forgets installed packages, so it is added when needed.
have_qrencode() {
  if command -v qrencode >/dev/null 2>&1; then return 0; fi
  if [ "${CLOUD_SHELL:-}" != true ]; then return 1; fi
  { sudo -n apt-get update -qq && sudo -n apt-get install -y -qq qrencode; } </dev/null >"$LOG" 2>&1 || return 1
  command -v qrencode >/dev/null 2>&1
}

show_app_link() {
  local link
  link=$(printf '{"p":"%s","k":"%s","r":"%s","a":"%s","c":"%s"}' "$PROJECT" "$API_KEY" "$REGION" "$APP_ID" "$CREATOR_CODE" | tool setup-link) ||
    die "Could not make the setup link."
  say ""
  say "=== For the Recipe Ledger app ==="
  if have_qrencode; then
    printf '%s' "$link" | qrencode -t ANSIUTF8
    say "$link"
    say "Scan the code in the app: Settings › Shared libraries › Set up my storage. Or copy the whole link and use"
    say "Paste a link there."
  else
    say "$link"
    say "Copy the whole link to your phone, then in the app: Settings › Shared libraries › Paste a link."
    say "(To get a QR code here, install qrencode and run ./setup.sh again.)"
  fi
  say "It holds the project id, region, app id, a public API key and a one-time creator code (valid 7 days)."
  say "Don't share it. Run ./setup.sh again for a new code."
}

finish() {
  if [ -n "${BACKUP_STRING:-}" ]; then
    show_backup
    BACKUP_STRING=''
    wait_for_saved
  elif [ "$MODE" != update ]; then
    say ""
    say "Fingerprints (safe to share): uid $UID_FP · kek $KEK_FP"
  fi
  if [ "$MODE" != update ]; then show_app_link; fi
  if [ "$SPEND_CAP_MISSING" = 1 ]; then print_spend_cap_steps; fi
  say ""
  say "Done in $(((SECONDS + 30) / 60)) min. Check it yourself: ${GUIDE_URL}#check"
  if [ "$CHECK_FAIL" -gt 0 ]; then
    printf '\nSetup finished, but %s checks failed (above).\n' "$CHECK_FAIL" >&2
    exit 2
  fi
}

# ---------- the modes ----------

run_setup() {
  REGION=${REGION:-}
  header "$MODE"
  begin_steps 10
  step_checks
  step_project
  set_tf_vars
  step_bucket
  step_terraform
  step_infra
  step_secrets
  step_deploy
  step_cleanup
  step_creator_code
  step_health
  finish
}

# Code and infrastructure only. It never makes, changes or shows a secret.
run_update() {
  load_context
  [ -n "$REGION" ] || die "Project $PROJECT has no database yet. Run ./setup.sh $PROJECT first."
  set_tf_vars
  header update
  begin_steps 6
  check_firebase_login
  if ! secret_ready RL_UID_KEY || ! secret_ready RL_KEK; then
    die "A secret is missing. Run ./setup.sh $PROJECT --restore with your backup string."
  fi
  build_tool
  step_done "Checks" ok
  step_terraform
  step_infra
  step_deploy
  step_cleanup
  step_health
  finish
}

run_check() {
  load_context
  [ -n "$REGION" ] || die "Project $PROJECT has no database yet. Run ./setup.sh $PROJECT first."
  set_tf_vars
  header check
  begin_steps 2
  build_tool
  install_terraform
  tf_init
  step_done "Checks" ok
  run_health_checks
  step_done "Health check" "$HEALTH_RESULT"
  if [ "$CHECK_FAIL" -gt 0 ]; then
    printf '\n%s checks failed (above).\n' "$CHECK_FAIL" >&2
    exit 2
  fi
}

run_backup() {
  load_context
  build_tool
  ask "Type the project id to show the backup string: "
  [ "$ANSWER" = "$PROJECT" ] || die "That is not the project id. Nothing was shown."
  if ! secret_ready RL_UID_KEY || ! secret_ready RL_KEK; then die "The secrets are missing in $PROJECT."; fi
  fingerprints || die "Could not read the secrets."
  show_backup
}

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")"
  # shellcheck source=infra/lib.sh
  source infra/lib.sh
  PROJECT=${1:-}
  MODE=setup
  BACKUP_STRING=''
  SPEND_CAP_MISSING=0
  trap on_exit EXIT
  [ -n "$PROJECT" ] || usage
  [ "$#" -le 2 ] || usage
  case "${2:-}" in
    '') ;;
    --check) MODE=check ;;
    --backup) MODE=backup ;;
    --restore) MODE=restore ;;
    --update) MODE=update ;;
    *) usage ;;
  esac
  check_environment
  require_project_id "$PROJECT"
  check_options
  ensure_node
  case $MODE in
    setup | restore | update)
      choose_firebase
      warn_if_not_release
      ;;
  esac
  case $MODE in
    setup | restore) run_setup ;;
    update) run_update ;;
    check) run_check ;;
    backup) run_backup ;;
  esac
}

main "$@"
