#!/usr/bin/env bash
# Helpers for setup.sh, update.sh and uninstall.sh. Source this file; don't run it.
#
# Rules for everything in this file:
#   - never `set -x`, never print a secret (the backup string is shown by setup.sh, on purpose)
#   - a secret travels only through pipes: not in arguments, not in files, not in environment variables
#   - on an error: one plain sentence and what to do next (die)
#
# Variables set here are read by the scripts that source this file.
# shellcheck disable=SC2034

# gcloud must never stop to ask (for example "enable this API and retry?"): its questions can be hidden
# behind 2>/dev/null and would hang the script. Every answer it needs is given by the scripts.
export CLOUDSDK_CORE_DISABLE_PROMPTS=1

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
INFRA="$ROOT/infra"
# shellcheck source=/dev/null
source "$INFRA/versions.env"

GUIDE_URL=https://ekros.org/app/recipe-ledger/developers/
DEFAULT_REGION=us-central1
# Most function instances at once: caps the cost if the function is ever flooded (health check 7 expects it).
FUNCTION_MAX_INSTANCES=2
# The state bucket is always here, whatever region the data uses: Cloud Storage's free amount covers only
# Standard storage in us-central1, us-east1 and us-west1 (the state holds no family data).
STATE_LOCATION=us-central1
# Cloud Run "Tier 1" regions get the full free amount for the function. Source: cloud.google.com/run/pricing.
TIER1_REGIONS=" asia-east1 asia-northeast1 asia-northeast2 europe-north1 europe-southwest1 europe-west1 europe-west4 europe-west8 europe-west9 me-west1 us-central1 us-east1 us-east4 us-east5 us-south1 us-west1 "
TERRAFORM_BIN="$HOME/.local/bin/terraform"
RUNBOOK_VERSION=$(git -C "$ROOT" describe --tags --always 2>/dev/null || echo unversioned)

# Output of noisy commands goes here. It is shown only when the command fails, and is removed on exit.
LOG=$(mktemp)
STEP=0
TOTAL=0
SECONDS=0

# ---------- messages ----------

say() { printf '%s\n' "$*"; }
warn() { printf 'Note: %s\n' "$*" >&2; }

die() {
  printf '\nERROR: %s\n' "$*" >&2
  exit 1
}

# One line per step: "[3/10] Terraform state bucket ........ created gs://..."
begin_steps() {
  TOTAL=$1
  STEP=0
}

step_done() {
  local label=$1 result=$2 dots n
  STEP=$((STEP + 1))
  n=$((42 - ${#label}))
  if [ "$n" -lt 3 ]; then n=3; fi
  dots=$(printf '%*s' "$n" '' | tr ' ' '.')
  printf '[%s/%s] %s %s %s\n' "$STEP" "$TOTAL" "$label" "$dots" "$result"
}

# ask "prompt" -> ANSWER. Stops when there is nobody to answer.
ask() {
  read -r -p "$1" ANSWER || die "No answer. Run this in a terminal."
}

ask_secret() {
  read -r -s -p "$1" ANSWER || die "No answer. Run this in a terminal."
  printf '\n' >&2
}

yes_no() {
  local answer
  ask "$1"
  answer=$ANSWER
  [ "$answer" = y ] || [ "$answer" = Y ] || [ "$answer" = yes ]
}

# ---------- checks before anything changes ----------

valid_project_id() {
  [[ $1 =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]
}

require_project_id() {
  valid_project_id "$1" || die "Project id must be 6–30 characters: lower case letters, digits, dashes."
}

need_tool() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is missing. $2"
}

# Cloud Shell, or any Linux with gcloud and an account that is signed in.
check_environment() {
  [ -n "${BASH_VERSION:-}" ] || die "Run this in Cloud Shell: https://shell.cloud.google.com"
  [ "$(uname -s)" = Linux ] || die "Run this in Cloud Shell: https://shell.cloud.google.com"
  command -v gcloud >/dev/null 2>&1 || die "Run this in Cloud Shell: https://shell.cloud.google.com"
  need_tool curl "Install it, or use Cloud Shell: https://shell.cloud.google.com"
  need_tool jq "Install it, or use Cloud Shell: https://shell.cloud.google.com"
  need_tool sha256sum "Install it, or use Cloud Shell: https://shell.cloud.google.com"
  local account
  account=$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null | sed -n 1p)
  [ -n "$account" ] || die "gcloud is not signed in. Run: gcloud auth login   then run this again."
}

check_options() {
  BUDGET_USD=${BUDGET_USD:-1}
  SPEND_CAP_USD=${SPEND_CAP_USD:-5}
  [[ $BUDGET_USD =~ ^[1-9][0-9]*$ ]] || die "BUDGET_USD must be a whole number of dollars, at least 1."
  [[ $SPEND_CAP_USD =~ ^[0-9]+$ ]] || die "SPEND_CAP_USD must be a whole number of dollars. 0 turns the spend cap off."
}

# Releases are tags. A branch or an edited copy still works, but it is not what was tested.
warn_if_not_release() {
  git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1 || return 0
  if ! git -C "$ROOT" describe --exact-match --tags HEAD >/dev/null 2>&1; then
    warn "You are not on a release tag. Admins should run a tag: git checkout <tag> (see the Releases page of this repo)."
  fi
  if [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]; then
    warn "This copy of the scripts has changes that are not committed."
  fi
}

node_major() {
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

# Node builds the function and runs functions/lib/keys/tool.js. Cloud Shell has nvm if its Node is too old.
ensure_node() {
  if [ "$(node_major)" -ge "$NODE_MIN" ]; then return 0; fi
  if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
    set +u
    # shellcheck source=/dev/null
    source "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
    nvm install 24 >/dev/null 2>&1 || true
    nvm use 24 >/dev/null 2>&1 || true
    set -u
  fi
  if [ "$(node_major)" -lt "$NODE_MIN" ]; then
    die "Node.js $NODE_MIN or newer is needed. Run: nvm install 24   then run this again."
  fi
  return 0
}

version_at_least() { # version_at_least <have> <want>
  [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | sed -n 1p)" = "$2" ]
}

# The Firebase CLI in Cloud Shell, if it is new enough; else the exact version from versions.env.
FIREBASE=()
choose_firebase() {
  local have=''
  if command -v firebase >/dev/null 2>&1; then
    have=$(firebase --version 2>/dev/null | tail -n 1 || true)
  fi
  if [[ $have =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && version_at_least "$have" "$FIREBASE_TOOLS_MIN"; then
    FIREBASE=(firebase)
  else
    need_tool npx "Install Node.js, or use Cloud Shell: https://shell.cloud.google.com"
    FIREBASE=(npx --yes "firebase-tools@$FIREBASE_TOOLS_PIN")
  fi
}

# Only asks whether someone is signed in. Listing projects can fail for other reasons (for example the Firebase
# terms not accepted yet); those show up later, at the Firebase step, with their own message.
check_firebase_login() {
  "${FIREBASE[@]}" login:list 2>/dev/null | grep -q "Logged in as" ||
    die "Run: firebase login --no-localhost   then run ./setup.sh again."
}

# ---------- the project ----------

# Sets BILLING (account id) and REGION (empty if there is no database yet) from the project itself.
load_context() {
  gcloud projects describe "$PROJECT" >/dev/null 2>&1 ||
    die "Project $PROJECT was not found. Run ./setup.sh $PROJECT first."
  BILLING=$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)' 2>/dev/null | sed 's#^billingAccounts/##') || BILLING=''
  [ -n "$BILLING" ] || die "Project $PROJECT has no billing account. Run ./setup.sh $PROJECT first."
  REGION=$(gcloud firestore databases describe --database='(default)' --project="$PROJECT" --format='value(locationId)' 2>/dev/null) || REGION=''
}

existing_region() {
  gcloud firestore databases describe --database='(default)' --project="$PROJECT" --format='value(locationId)' 2>/dev/null || true
}

set_tf_vars() {
  STATE_BUCKET="$PROJECT-tfstate"
  TF_VARS=(-var "project=$PROJECT" -var "region=$REGION" -var "billing_account=$BILLING" -var "budget_usd=$BUDGET_USD")
}

is_tier1() {
  [[ $TIER1_REGIONS == *" $1 "* ]]
}

# Asks once. Free for a family only in a Tier 1 region, so another one is questioned.
choose_region() {
  if [ -n "${REGION:-}" ]; then return 0; fi
  local choice
  while true; do
    ask "Region for your data [$DEFAULT_REGION]. It can't be changed later: "
    choice=${ANSWER:-$DEFAULT_REGION}
    if [[ ! $choice =~ ^[a-z]+-[a-z]+[0-9]+$ ]]; then
      say "That is not a region name. Examples: us-central1, europe-west1."
      continue
    fi
    if is_tier1 "$choice"; then
      REGION=$choice
      return 0
    fi
    say "$choice gets a smaller free amount for the function (Cloud Run Tier 2 region)."
    if yes_no "Use $choice anyway? [y/N] "; then
      REGION=$choice
      return 0
    fi
  done
}

# ---------- Terraform ----------

install_terraform() {
  local have='' zip dir
  if [ -x "$TERRAFORM_BIN" ]; then
    have=$("$TERRAFORM_BIN" version -json 2>/dev/null | jq -r '.terraform_version // ""' || true)
  fi
  if [ "$have" = "$TERRAFORM_VERSION" ]; then
    TERRAFORM_RESULT="already installed"
    return 0
  fi
  [ "$(uname -m)" = x86_64 ] || die "This computer is not x86_64. Use Cloud Shell: https://shell.cloud.google.com"
  [ -n "$TERRAFORM_SHA256_LINUX_AMD64" ] ||
    die "infra/versions.env has no SHA-256 for Terraform $TERRAFORM_VERSION. See the comment in that file."
  need_tool unzip "Install it, or use Cloud Shell: https://shell.cloud.google.com"
  dir=$(mktemp -d)
  zip="$dir/terraform.zip"
  curl -fsSL -o "$zip" "https://releases.hashicorp.com/terraform/$TERRAFORM_VERSION/terraform_${TERRAFORM_VERSION}_linux_amd64.zip" ||
    die "Could not download Terraform $TERRAFORM_VERSION. Check the connection and run again."
  if ! printf '%s  %s\n' "$TERRAFORM_SHA256_LINUX_AMD64" "$zip" | sha256sum --check --status; then
    rm -rf "$dir"
    die "The Terraform download does not match its checksum. It was not installed."
  fi
  mkdir -p "$(dirname "$TERRAFORM_BIN")"
  unzip -o -q "$zip" terraform -d "$dir"
  install -m 0755 "$dir/terraform" "$TERRAFORM_BIN"
  rm -rf "$dir"
  TERRAFORM_RESULT="installed in ~/.local/bin"
}

# Terraform signs in with the same Google account as gcloud, for this one command (it can't renew the token).
tf() {
  local token
  token=$(gcloud auth print-access-token) || die "Could not get a Google access token. Run: gcloud auth login"
  TF_IN_AUTOMATION=1 GOOGLE_OAUTH_ACCESS_TOKEN=$token "$TERRAFORM_BIN" -chdir="$INFRA" "$@"
}

tf_init() {
  tf init -input=false -reconfigure "-backend-config=bucket=$STATE_BUCKET" >"$LOG" 2>&1 || {
    tail -n 30 "$LOG" >&2
    die "Terraform could not start. The lines above say why. Run again."
  }
}

tf_apply() {
  tf apply -input=false -auto-approve "${TF_VARS[@]}" >"$LOG" 2>&1
}

# Terraform's last failure is in $LOG. Two causes have their own sentence.
explain_terraform_failure() {
  tail -n 30 "$LOG" >&2
  if grep -qiE 'terms of service|accept.*terms|firebase.*permission' "$LOG"; then
    die "Open https://console.firebase.google.com, accept the terms (Add project › pick $PROJECT), then run again."
  fi
  if grep -qiE 'SERVICE_DISABLED|has not been used in project|accessNotConfigured|is not enabled' "$LOG"; then
    die "Google is still enabling services. Wait 2 minutes and run again."
  fi
  die "Terraform failed. The lines above say why. Run again; if it repeats, open an issue with the output (no secrets in it)."
}

# ---------- Google REST calls ----------

# gapi METHOD URL [JSON]  ->  API_CODE and API_BODY. The access token goes to curl on stdin, not in the arguments.
gapi() {
  local method=$1 url=$2 body=${3:-} token out
  local args=(-sS -X "$method" -K - -w $'\n%{http_code}' -H 'Content-Type: application/json')
  token=$(gcloud auth print-access-token) || die "Could not get a Google access token. Run: gcloud auth login"
  if [ -n "$body" ]; then args+=(--data "$body"); fi
  out=$({
    printf 'header = "Authorization: Bearer %s"\n' "$token"
    printf 'header = "x-goog-user-project: %s"\n' "$PROJECT"
  } | curl "${args[@]}" "$url") || die "Could not reach Google at $url"
  API_CODE=${out##*$'\n'}
  API_BODY=${out%$'\n'*}
}

# Whether Firebase Authentication is on. API_BODY then holds its settings, with a secret part: never print it.
auth_is_on() {
  gapi GET "https://identitytoolkit.googleapis.com/admin/v2/projects/$PROJECT/config"
  [ "$API_CODE" = 200 ]
}

doc_base() {
  printf 'https://firestore.googleapis.com/v1/projects/%s/databases/(default)/documents' "$PROJECT"
}

# ---------- secrets ----------

tool() {
  node "$ROOT/functions/lib/keys/tool.js" "$@"
}

# tool.js is TypeScript: install and build the function once per run.
build_tool() {
  if [ -n "${TOOL_BUILT:-}" ]; then return 0; fi
  if ! npm ci --prefix "$ROOT/functions" --no-audit --no-fund >"$LOG" 2>&1; then
    tail -n 30 "$LOG" >&2
    die "Could not install the function's packages. The lines above say why."
  fi
  if ! npm --prefix "$ROOT/functions" run build >"$LOG" 2>&1; then
    tail -n 30 "$LOG" >&2
    die "Could not build the function code. The lines above say why."
  fi
  TOOL_BUILT=1
}

secret_ready() { # secret_ready NAME: it has an enabled version
  local found
  found=$(gcloud secrets versions list "$1" --project="$PROJECT" --filter='state=ENABLED' --limit=1 --format='value(name)' 2>/dev/null) || return 1
  [ -n "$found" ]
}

secret_value() { # prints the secret: always pipe it, never keep it in a variable you print
  gcloud secrets versions access latest --secret="$1" --project="$PROJECT"
}

secret_add() { # the value comes on stdin
  gcloud secrets versions add "$1" --project="$PROJECT" --data-file=- >/dev/null
}

# Sets UID_FP and KEK_FP from the stored secrets. Returns 1 if they can't be read.
fingerprints() {
  UID_FP=$(secret_value RL_UID_KEY 2>/dev/null | tool fp uid 2>/dev/null) || return 1
  KEK_FP=$(secret_value RL_KEK 2>/dev/null | tool fp kek 2>/dev/null) || return 1
}

# Sets SERVER_UID_FP and SERVER_KEK_FP from config/server. Returns 0 found, 1 not there, 2 can't read.
read_server_fps() {
  SERVER_UID_FP=''
  SERVER_KEK_FP=''
  gapi GET "$(doc_base)/config/server"
  case $API_CODE in
    200)
      SERVER_UID_FP=$(jq -r '.fields.uidKeyFp.stringValue // ""' <<<"$API_BODY")
      SERVER_KEK_FP=$(jq -r '.fields.kekFp.stringValue // ""' <<<"$API_BODY")
      return 0
      ;;
    404) return 1 ;;
    *) return 2 ;;
  esac
}

# The backup string, from the stored secrets, on stdout.
backup_string() {
  {
    printf '{"uid":"%s","kek":"%s"}' "$(secret_value RL_UID_KEY)" "$(secret_value RL_KEK)"
  } | tool backup-encode
}

# ---------- health check ----------

CHECK_OK=0
CHECK_FAIL=0
CHECK_WARN=0
check_ok() {
  CHECK_OK=$((CHECK_OK + 1))
  printf '        ok    %s\n' "$1"
}
check_fail() {
  CHECK_FAIL=$((CHECK_FAIL + 1))
  printf '        FAIL  %s\n' "$1"
}
check_warn() {
  CHECK_WARN=$((CHECK_WARN + 1))
  printf '        WARN  %s\n' "$1"
}

check_infra() {
  local code=0
  tf plan -input=false -detailed-exitcode "${TF_VARS[@]}" >"$LOG" 2>&1 || code=$?
  case $code in
    0) check_ok "Infrastructure matches the code" ;;
    2) check_fail "Infrastructure differs from the code. Run ./setup.sh $PROJECT to fix it." ;;
    *) check_fail "Terraform could not compare the infrastructure. Run ./setup.sh $PROJECT." ;;
  esac
}

check_secrets() {
  SECRETS_READY=0
  if secret_ready RL_UID_KEY && secret_ready RL_KEK; then
    SECRETS_READY=1
    check_ok "Both secrets have a version"
  else
    check_fail "A secret has no enabled version. Run ./setup.sh $PROJECT --restore with your backup string."
  fi
}

check_fingerprints() {
  local rc=0
  if [ "$SECRETS_READY" != 1 ]; then
    check_fail "Fingerprints not compared: a secret is missing"
    return 0
  fi
  fingerprints || {
    check_fail "Could not read the secrets"
    return 0
  }
  read_server_fps || rc=$?
  if [ "$rc" = 1 ]; then
    check_fail "config/server is missing in Firestore"
  elif [ "$rc" != 0 ]; then
    check_fail "Could not read config/server (HTTP $API_CODE)"
  elif [ "$SERVER_UID_FP" = "$UID_FP" ] && [ "$SERVER_KEK_FP" = "$KEK_FP" ]; then
    check_ok "Secret fingerprints match the data (uid $UID_FP · kek $KEK_FP)"
  else
    check_fail "The secrets don't match this project's data. Don't continue. Run --restore with the right backup string."
  fi
}

check_rules_deployed() {
  local release ruleset remote local_hash remote_hash
  gapi GET "https://firebaserules.googleapis.com/v1/projects/$PROJECT/releases/cloud.firestore"
  if [ "$API_CODE" != 200 ]; then
    check_fail "No Firestore rules are deployed"
    return 0
  fi
  release=$API_BODY
  ruleset=$(jq -r '.rulesetName // ""' <<<"$release")
  gapi GET "https://firebaserules.googleapis.com/v1/$ruleset"
  if [ "$API_CODE" != 200 ]; then
    check_fail "Could not read the deployed rules"
    return 0
  fi
  remote=$(jq -r '.source.files[0].content // ""' <<<"$API_BODY")
  remote_hash=$(printf '%s' "$remote" | sha256sum | cut -d' ' -f1)
  local_hash=$(printf '%s' "$(cat "$ROOT/firestore.rules")" | sha256sum | cut -d' ' -f1)
  if [ "$remote_hash" = "$local_hash" ]; then
    check_ok "Deployed rules are the rules in firestore.rules"
  else
    check_fail "Deployed rules differ from firestore.rules. Run ./setup.sh $PROJECT."
  fi
}

check_rules_deny() {
  local out code body
  out=$(curl -sS -w $'\n%{http_code}' "$(doc_base)/probe/denied?key=$API_KEY") || {
    check_fail "Could not reach Firestore"
    return 0
  }
  code=${out##*$'\n'}
  body=${out%$'\n'*}
  if [ "$code" = 403 ] && [[ $body == *"Missing or insufficient permissions"* ]]; then
    check_ok "The rules refuse a stranger (no sign-in: 403)"
  else
    check_fail "A stranger was not refused by the rules (HTTP $code). A new API key can take 5 minutes: wait, then run --check."
  fi
}

check_function_answers() {
  local out code body
  out=$(curl -sS -w $'\n%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"data":{"op":"keys"}}' \
    "https://$REGION-$PROJECT.cloudfunctions.net/rl") || {
    check_fail "Could not reach the function"
    return 0
  }
  code=${out##*$'\n'}
  body=${out%$'\n'*}
  if [[ $body == *UNAUTHENTICATED* ]]; then
    check_ok "The function answers and asks for a sign-in"
  else
    check_fail "The function did not answer as expected (HTTP $code)"
  fi
}

# POST {"data":{...}} to the function. Sets FN_CODE and FN_BODY; returns 1 when it can't be reached.
call_function() {
  local out
  out=$(curl -sS -w $'\n%{http_code}' -X POST -H 'Content-Type: application/json' -d "$1" \
    "https://$REGION-$PROJECT.cloudfunctions.net/rl") || return 1
  FN_CODE=${out##*$'\n'}
  FN_BODY=${out%$'\n'*}
}

check_auth() {
  if ! auth_is_on; then
    check_fail "Firebase Authentication is not on, so nobody can sign in. Run ./setup.sh $PROJECT"
  elif jq -e '[.signIn.email.enabled, .signIn.phoneNumber.enabled, .signIn.anonymous.enabled] | any(. == true)' <<<"$API_BODY" >/dev/null; then
    check_warn "Firebase Authentication is on, but also allows email, phone or anonymous sign-in. The app does not use them: turn them off in the Firebase console"
  else
    check_ok "Firebase Authentication is on, with no other sign-in method"
  fi
}

# The function checks itself: Firestore, both secrets, signing and the sign-in clients. A permission Google
# has just granted can take a minute or two to arrive, so a bad answer is asked again for up to 2 minutes
# (6 calls; the function allows 30 a minute).
check_health_op() {
  local try summary
  for try in 1 2 3 4 5 6; do
    FN_BODY=''
    call_function '{"data":{"op":"health"}}' || FN_BODY=''
    summary=$(jq -r '(.result.checks // empty) | "health: firestore \(.firestore) · uid key \(.uidKey) · kek \(.kek) · signing \(.signing) · clients \(.clients)"' <<<"$FN_BODY" 2>/dev/null) || summary=''
    if jq -e '(.result.checks // {}) | (length == 5) and (to_entries | all(.value == "ok"))' <<<"$FN_BODY" >/dev/null 2>&1; then
      check_ok "Health op: all checks ok"
      say "              $summary"
      return 0
    fi
    if [ "$try" -lt 6 ]; then
      if [ "$try" = 1 ]; then say "        Waiting up to 2 minutes: Google can be slow to grant a new permission."; fi
      sleep 20
    fi
  done
  check_fail "Health op: not all checks ok. Run ./setup.sh $PROJECT --check again in a few minutes; if it stays, run ./setup.sh $PROJECT."
  if [ -n "$summary" ]; then say "              $summary"; fi
}

# A made-up token that has the shape of an ID token (three parts, over 100 characters) and says it is signed
# with HS256. The function takes only RS256 from Google, so it must answer TOKEN_INVALID and never a token.
JUNK_ID_TOKEN=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJodHRwczovL2FjY291bnRzLmdvb2dsZS5jb20iLCJhdWQiOiJybC1zZXR1cC1jaGVjayIsInN1YiI6InJsLXNldHVwLWNoZWNrIn0.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA

check_session_refuses() {
  local body got
  body=$(jq -n --arg t "$JUNK_ID_TOKEN" '{data: {op: "session", idToken: $t, salt: "AAAAAAAAAAAAAAAAAAAAAA"}}')
  call_function "$body" || {
    check_fail "Could not reach the function"
    return 0
  }
  got=$(jq -r 'if .result.token then "a token" else (.error.details.code // "no error code") end' <<<"$FN_BODY" 2>/dev/null) || got="no JSON"
  if [ "$got" = TOKEN_INVALID ]; then
    check_ok "The session op refuses a bad token"
  else
    check_fail "The session op did not refuse a bad token as expected (got: $got, HTTP $FN_CODE)"
  fi
}

check_function_settings() {
  local json
  json=$(gcloud run services describe rl --region="$REGION" --project="$PROJECT" --format=json 2>/dev/null) || {
    check_fail "The function (Cloud Run service rl) was not found in $REGION"
    return 0
  }
  if jq -e '
      (.spec.template.spec.serviceAccountName | startswith("rl-api@"))
      and ((.spec.template.metadata.annotations["autoscaling.knative.dev/maxScale"] // "") == "2")
      and ((.spec.template.metadata.annotations["autoscaling.knative.dev/minScale"] // "0") == "0")
    ' <<<"$json" >/dev/null; then
    check_ok "The function runs as rl-api, at most 2 instances, none kept warm"
  else
    check_fail "The function settings are not the expected ones (account rl-api, max 2, min 0). Run ./setup.sh $PROJECT."
  fi
}

# Every key document of every library must open with the KEK. Prints counts only.
check_keys() {
  local out rc=0 good bad
  if [ "$SECRETS_READY" != 1 ]; then
    check_fail "Keys not checked: a secret is missing"
    return 0
  fi
  gapi POST "$(doc_base):runQuery" '{"structuredQuery":{"from":[{"collectionId":"keys","allDescendants":true}]}}'
  if [ "$API_CODE" != 200 ]; then
    check_fail "Could not read the keys (HTTP $API_CODE)"
    return 0
  fi
  out=$({
    secret_value RL_KEK | jq -R '{kek: .}'
    printf '%s' "$API_BODY" | jq -c '{wraps: [.[] | select(.document) | .document | {
      lib: (.name | split("/")[6]),
      gen: (.name | split("/")[8] | tonumber),
      kekVersion: (.fields.kekVersion.integerValue | tonumber),
      w: .fields.w.bytesValue}]}'
  } | jq -s 'add' | tool check-wraps) || rc=$?
  good=$(jq -r '.ok // 0' <<<"$out" 2>/dev/null || echo 0)
  bad=$(jq -r '.failed // 0' <<<"$out" 2>/dev/null || echo 0)
  if [ "$rc" = 0 ]; then
    check_ok "Keys readable: $good ok, $bad failed"
  else
    check_fail "Keys readable: $good ok, $bad failed. Don't continue; compare the secrets with your backup string."
  fi
}

check_budget() {
  local names
  names=$(gcloud billing budgets list --billing-account="$BILLING" --format='value(displayName)' 2>/dev/null) || names=''
  if grep -qxF "Recipe Ledger $PROJECT" <<<"$names"; then
    check_ok "Budget alert \"Recipe Ledger $PROJECT\" exists"
  else
    check_fail "The budget alert is missing. Run ./setup.sh $PROJECT."
  fi
  if [ "$SPEND_CAP_USD" = 0 ]; then
    return 0
  fi
  if grep -qxF "Recipe Ledger spend cap $PROJECT" <<<"$names"; then
    check_ok "Spend cap budget exists"
  else
    SPEND_CAP_MISSING=1
    check_warn "Spend cap not set. Steps: ./setup.sh $PROJECT prints them; SPEND_CAP_USD=0 turns this note off."
  fi
}

# The function's build images pile up in Artifact Registry (0.5 GB is free). The policy deletes old ones.
check_cleanup_policy() {
  local json
  json=$(gcloud artifacts repositories describe gcf-artifacts --location="$REGION" --project="$PROJECT" --format=json 2>/dev/null) || {
    check_fail "Artifact Registry repository gcf-artifacts not found in $REGION"
    return 0
  }
  if jq -e '((.cleanupPolicyDryRun // false) | not) and ([(.cleanupPolicies // {}) | to_entries[] | select(.value.action == "DELETE" and (.value.condition.olderThan // "") != "")] | length > 0)' <<<"$json" >/dev/null; then
    check_ok "Old build images are deleted (cleanup policy set)"
  else
    check_fail "No cleanup policy on gcf-artifacts. Run ./setup.sh $PROJECT."
  fi
}

# Prints one line per check, then returns the number of failures through CHECK_FAIL.
run_health_checks() {
  CHECK_OK=0
  CHECK_FAIL=0
  CHECK_WARN=0
  SPEND_CAP_MISSING=0
  API_KEY=$(tf output -raw api_key 2>/dev/null) || API_KEY=''
  check_infra
  check_secrets
  check_fingerprints
  check_rules_deployed
  if [ -n "$API_KEY" ]; then
    check_rules_deny
  else
    check_fail "Could not read the API key from Terraform"
  fi
  check_auth
  check_function_answers
  check_health_op
  check_session_refuses
  check_function_settings
  check_keys
  check_budget
  check_cleanup_policy
  HEALTH_RESULT="$CHECK_OK ok, $CHECK_FAIL failed"
  if [ "$CHECK_WARN" -gt 0 ]; then HEALTH_RESULT="$HEALTH_RESULT, $CHECK_WARN to do"; fi
}

print_spend_cap_steps() {
  cat <<EOF

=== One more step: spend cap (recommended) ===
A budget alert only sends email. A spend cap pauses the function for the rest of the month when the cost
passes the limit, so a misuse can't run up a bill. Google offers it as a Preview feature in the console; the
scripts can't set it. It takes one minute:
  1. Open https://console.cloud.google.com/billing/$BILLING/budgets?project=$PROJECT
  2. Create budget. Name it exactly: Recipe Ledger spend cap $PROJECT
  3. Scope: project $PROJECT, service Cloud Functions (Cloud Run functions).
  4. Amount: \$$SPEND_CAP_USD a month.
  5. Under Actions turn on the spend cap, then save.
The function then shows errors in the app until next month or until you lift the cap. Don't want it?
Run with SPEND_CAP_USD=0. Run ./setup.sh $PROJECT --check to see if it is set.
EOF
}
