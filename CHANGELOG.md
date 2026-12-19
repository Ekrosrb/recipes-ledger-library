# Changelog

Each release lists the API version it serves, the app versions it works with, and the app commit its sample files
come from.

## [1.0.0] - 2026-12-19
api 1 (serves 1–1) · app ≥ 2.0.0 · vectors sync/v1 + crypto/v1 + membership/v1 + session/v1 @ app fe31d01

First release for everyone. It has everything from the `v0.5.0-rc` test versions.

All 1.x versions work with app 2.0.0 and newer. An update from one 1.x version to a later one needs no new setup link, no
new secrets and no manual step, and the backup string stays valid. A change that breaks this will be version 2.0.0.

Coming from 0.4.0: run `./update.sh <project-id> v1.0.0`, then `./setup.sh <project-id>` once, and scan the new QR.
### Added
- Sign-in without a password: the new function ops `session` and `health`, which need no sign-in. `session` turns a
  Google ID token from the Recipe Ledger app into a Firebase sign-in for a member id that is only known inside your
  project. `health` reports whether Firestore, both secrets, signing and the sign-in clients work (an answer is kept
  for 10 minutes when all is well, 30 seconds when not). Neither op returns a secret, an email or a name.
- The function now uses the secret `RL_UID_KEY`. An existing project gets it bound by `./update.sh`; no new secret is made.
- It accepts the sign-in clients of the Recipe Ledger app (`WEB_CLIENT_ID`, `ANDROID_CLIENT_IDS`). `setup.sh` writes
  both into `functions/.env.<project-id>`. A fork of the app with its own Google clients sets `RL_WEB_CLIENT_ID` and
  `RL_ANDROID_CLIENT_IDS` (comma list) before it runs `setup.sh`. A bad value stops setup with a message.
- The health check has two more lines: "Health op: all checks ok" (with a one-line summary of the five checks; it asks
  again for up to 2 minutes, because Google can be slow to grant a new permission) and "The session op refuses a bad
  token".
- Setup turns Firebase Authentication on. Without it Google refuses every sign-in. Terraform turns on the version "with
  Identity Platform": free up to 50,000 users a month, and it can't be removed again. If Authentication is already on,
  setup takes it over as it is. One more health check line says whether it is on.
- Setup always shows the setup link as a QR code in Cloud Shell. Before, `qrencode` was missing there and only the link came.
- `functions/api.json` has the release `version`. `dev/scripts/check-release.mjs` checks it against the CHANGELOG.
- `tool.js client-ids` prints the two client lines.
- Op `mine`: a signed-in person gets the libraries they are a member of, `{libs: [{lib, role}]}`, sorted by id. A library that is being deleted is left out. No names, no keys, nobody else. The app uses it to find a person's libraries again after a restore. `api` stays 1.
- When a person is removed from a library, or leaves it, and is in no other library of the project and is not a creator, their sign-in record is deleted too. The reply of `remove` and `meDelete` says `account`: `deleted` or `kept`.
### Changed
- The app's package name is now `org.ekros.recipeledger`. `./update.sh` or `./setup.sh` registers it as a new Android
  app in your project (the old registration stays and does nothing). The app id changes, so make a new setup link:
  run `./setup.sh <project-id>` and scan the new QR.

## [0.4.0] - 2026-12-11
api 1 (serves 1–1) · app ≥ 2.0.0 (development builds) · vectors sync/v1 + crypto/v1 + membership/v1 @ app 3bbb67d
### Added
- `setup.sh <project-id>`: sets up the storage in your own Google project with one command, in Cloud Shell. It makes the
  project (if you say so), the Terraform state bucket, everything inside the project (Terraform, `infra/`), the two
  secrets, the rules, indexes and function, and a one-time creator code. It prints the backup string once, a setup
  link and QR for the app, and runs a health check. Safe to run again.
- `setup.sh <project-id> --check` (health check, changes nothing), `--backup` (shows the backup string again) and
  `--restore` (secrets from a backup string).
- `update.sh <project-id> <tag>` moves to a released version without touching the secrets. `uninstall.sh <project-id>`
  deletes the project. `uninstall.sh <project-id> --keep-project` removes the function, its build images, the
  database (all data), the secrets and the budgets. It keeps the project, its billing link, the APIs, the Firebase link,
  the API key, the Android app, the service account and the Terraform state, so `setup.sh` can run again at once. For a
  test project you reuse.
- Terraform variable `teardown` (default false). Only `--keep-project` sets it: it turns off the deletion protection of
  the two secrets so they can be removed.
- Budget alert (`BUDGET_USD`, default 1) and a spend cap (`SPEND_CAP_USD`, default 5, 0 turns it off). The spend cap is a
  Preview feature that the scripts can't set: setup prints the console steps and `--check` says whether it is set.
- Old build images in Artifact Registry are deleted after one day.
- Helper commands in `functions/lib/keys/tool.js`: `new-secret`, `creator-code`, `setup-link`, and `fp` for one plain payload.
### Fixed (first real run, in Cloud Shell)
- The Firebase sign-in check no longer fails for an account that has no Firebase projects yet.
- gcloud can no longer stop the scripts with a hidden question.
- The deploy gets the function's region, instance limit and full service account address from
  `functions/.env.<project-id>`.
- `uninstall.sh --keep-project` uses the current gcloud flags, and stops instead of skipping the secrets and the budget
  when it can't read the Terraform state.
### Changed
- The function runs as its own service account `rl-api`, not the default compute account.
- Layout: tests, sample files and development scripts moved to `dev/` (run `npm test` there). TypeScript and the build
  are in `functions/`, so deploying needs no test tools. `api.json` moved to `functions/`. `.firebaserc` is gone: every
  command names its project.
- `check-release` reads the line "Works with app ≥ X (API N)" in the README, and no longer checks a `package.json` version.
- README is short; the guide for admins is on the website.

## [0.3.0] - Unreleased
api 1 (serves 1–1) · app ≥ 2.0.0 (development builds) · vectors sync/v1 + crypto/v1 + membership/v1 @ app 3bbb67d
### Added
- Op `keys`: a member gets every key of a library. The library keys are stored locked with the secret `RL_KEK`.
- A key is made when a library is created and after a member is removed or leaves. Removed members never get it.
- Secret formats, fingerprints and the backup string, with sample files in `vectors/keys/v1`.
- `scripts/dev/seed.mjs creator-code` for a creator code on the emulator.
### Changed
- The function is now one callable, `rl`, with an `op` in the request. It replaces the HTTP function `rlApi`.
  Errors are Firebase error codes with a `details.code`. A delete that is not finished answers `{"more": true}`.
- Deleting your data or leaving a library still works when the key secret is missing, as long as no new key is needed.

## [0.2.0] - Unreleased
api 1 (serves 1–1) · app ≥ 2.0.0 (development builds) · vectors sync/v1 + crypto/v1 + membership/v1 @ app 3bbb67d
### Added
- Cloud Function with routes to create and delete a library, join with an invite, change a role, remove a member and
  delete your own data. Tests run on the local emulators.

## [0.1.0] - Unreleased
api 1 (serves 1–1) · app ≥ 2.0.0 (development builds) · vectors sync/v1 + crypto/v1 @ app 1283cf4
### Added
- Firestore security rules and their tests (run on the emulator).
- Sample files from the app for the sync and encryption formats, with tests.
- CI and release workflow.
