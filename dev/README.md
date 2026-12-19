# Development

For people who change the runbook. If you only want to set up a library, you don't need anything here: see the
[guide](https://ekros.org/app/recipe-ledger/developers/).

## What is here

| Path | What it is |
|---|---|
| `test/rules/` | Tests for `firestore.rules`. They run on the local Firestore emulator |
| `test/functions/` | Tests for the server code in `functions/`. They run on the local Auth, Firestore and Functions emulators |
| `test/membership/` | Tests for the membership rules and code hashes. No emulator |
| `test/session/` | Tests for sign-in (`session` and `health`): token checks with local test keys, uid, limits. No emulator |
| `test/vectors/` | Tests that read the sample files |
| `vectors/` | Sample files, so both sides read the same formats. `sync`, `crypto`, `membership` and `session/v1/nonce.json` are copied from the app. `keys` is written here, and so is `session/v1/uid.json` |
| `scripts/` | Update the sample files, seed the emulator, check a release |

## Run the tests

You need Node.js 24 and Java 21 or newer. Run everything from this folder.

```
cd dev
npm ci
npm ci --prefix ../functions
npm test
```

`npm test` starts the emulators by itself. You don't need a Google login or a real Firebase project.
On a slow machine set `FUNCTIONS_DISCOVERY_TIMEOUT=90` (seconds), or the Functions emulator can give up while it starts.

To run only part of it:

```
npm run test:vectors      # sample files, no emulator
npm run test:membership   # membership rules, no emulator
npm run test:session      # sign-in checks, no emulator
npm run test:rules        # rules, on the emulator
npm run test:functions    # server code, on the emulators
```

## Run it on your computer

```
npm run emulators
```

This starts the Auth, Firestore and Functions emulators for the project `demo-rl`. Point the app at them (Auth 9099,
Firestore 8080, Functions 5001). To create a library you need a creator code. In a second terminal:

```
node scripts/seed.mjs creator-code
```

It prints a code that works once. The script only talks to the emulator and refuses any project that is not `demo-*`.

`npm run emulators` and `npm run test:functions` first write `functions/.secret.local` with test secrets
(`vectors/keys/v1/secrets.json`). Those keys are public. The function refuses them anywhere but the emulator. The file
is ignored by git and is never deployed.

## Secrets

The function needs two secrets in the storage owner's project. `setup.sh` makes them once:

| Secret | What it is |
|---|---|
| `RL_KEK` | The key that locks the library keys stored in Firestore. Without it nobody can read a library |
| `RL_UID_KEY` | The key that turns a Google account into the member id used in libraries |

Each is a short text, `kek1:<version>:<64 hex>` and `uid1:<64 hex>`. Only the function can read them. The formats are
in `functions/src/keys/secrets.ts` and `vectors/keys/v1/`. `functions/src/keys/tool.ts` is the one helper the scripts
use to make, check and back up secrets.

## Test on a project you keep

For a reusable test project, remove the data and the paid parts after each run and keep the project:

```
./uninstall.sh <project-id> --keep-project
```

It deletes the function, its build images and buckets, the Firestore database (all data), the two secrets and the
budgets. It keeps the project, billing, the APIs, the Firebase link, the API key, the Android app, the service account
and the Terraform state, so a new `./setup.sh <project-id>` has nothing to clash with (deleted API keys, apps and
accounts stay reserved for about 30 days). It asks you to type the project id, and it is safe to run again: a step
whose thing is already gone is skipped. The database is only dropped from the Terraform state (`state rm`), so setup
makes it again. `-var teardown=true` is what lets Terraform delete the protected secrets; setup never sets it. A new
setup makes new secrets and a new backup string.

## Update the sample files

```
scripts/pull-vectors.sh <path-to-app-repo> <app-commit-or-tag>
```

`vectors/SOURCE.json` records which app commit they came from. The script leaves `vectors/keys/` and
`vectors/session/v1/uid.json` alone. The app commit must contain `session/v1/nonce.json`, or nothing is changed.
To write that folder again after a format change: `KEY_VECTORS_WRITE=1 node scripts/gen-key-vectors.ts`.

## Releases

Releases are tagged `vX.Y.Z` on `main`. `0.x` releases are for development only. `functions/api.json` holds the API
version the app talks to; it only goes up on a breaking change. Its `version` is the release.
`node scripts/check-release.mjs` checks that `functions/api.json` (API range and `version`), the "Works with app"
line in the top README and the top CHANGELOG entry agree.
