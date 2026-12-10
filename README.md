# Recipe Ledger library

Server side for shared libraries in the Recipe Ledger Android app.

**Status: early development.** This repo has the Firestore security rules, the server code for libraries and
keys, and their tests. There is nothing to deploy yet.

## What is here

| Path | What it is |
|---|---|
| `firestore.rules` | Who can read and write what in a library |
| `test/rules/` | Tests for the rules. They run on the local Firestore emulator |
| `functions/` | The server code: one callable function, `rl`, that changes who is in a library and hands out its keys |
| `test/functions/` | Tests for the server code. They run on the local Auth, Firestore and Functions emulators |
| `test/membership/` | Tests for the membership rules and code hashes. No emulator |
| `vectors/` | Sample files, so both sides read the same formats. `sync`, `crypto` and `membership` are copied from the app. `keys` is written here |
| `scripts/dev/` | Scripts for development: update the sample files, seed the emulator, check a release |
| `test/vectors/` | Tests that read those sample files |

Still to come: the setup and update scripts, and a guide for library admins.

## Run the tests

You need Node.js 24 and Java 21 or newer.

```
npm ci
npm ci --prefix functions
npm test
```

`npm test` starts the emulators by itself. You don't need a Google login or a real Firebase project.

To run only part of it:

```
npm run test:vectors      # sample files, no emulator
npm run test:membership   # membership rules, no emulator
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
node scripts/dev/seed.mjs creator-code
```

It prints a code that works once. The script only talks to the emulator and refuses any project that is not `demo-*`.

`npm run emulators` and `npm run test:functions` first write `functions/.secret.local` with test secrets
(`vectors/keys/v1/secrets.json`). Those keys are public. The function refuses them anywhere but the emulator. The file
is ignored by git and is never deployed.

## Secrets

The function needs two secrets in the admin's project, both made once by the setup script:

| Secret | What it is |
|---|---|
| `RL_KEK` | The key that locks the library keys stored in Firestore. Without it nobody can read a library |
| `RL_UID_KEY` | The key that turns a Google account into the member id used in libraries |

Each is a short text, `kek1:<version>:<64 hex>` and `uid1:<64 hex>`. Only the function can read them.

The **backup string** (`RLB1-` and groups of letters) holds both. It is the only way to bring a library back in a new
project. Keep it in a password manager. Never paste it in an issue, a chat or a log. Anyone who has it and a copy of the
database can read the libraries. The setup scripts that make and restore it are not written yet; the format is in
`functions/src/keys/secrets.ts` and `vectors/keys/v1/`.

## What the setup scripts will need to do

For the scripts still to come, the contract is:

- Make both secrets before the first deploy, and deploy without prompts.
- Register an Android app in the admin's project (package `io.github.ekrosrb.recipeledger`, no SHA-1) and read its app id.
- Put the app id in the setup QR: `{"p": project, "k": api key, "r": region, "a": app id}`.

## Update the sample files

```
scripts/dev/pull-vectors.sh <path-to-app-repo> <app-commit-or-tag>
```

`vectors/SOURCE.json` records which app commit they came from. The script leaves `vectors/keys/` alone.
To write that folder again after a format change: `KEY_VECTORS_WRITE=1 node scripts/dev/gen-key-vectors.ts`.

## Versions

Releases are tagged `vX.Y.Z` on `main`. `0.x` releases are for development only.

`api.json` holds the API version the app talks to. It only goes up on a breaking change.

| Release | API | App |
|---|---|---|
| v0.x | 1 | 2.0.0 development builds |

## Disclaimer

Provided as is, without warranty. Each shared library lives in a Firebase project that its admin owns, pays for and
controls. Every member's phone keeps a full copy of the library.

## Contact

Security issues: see [SECURITY.md](SECURITY.md). Other questions: support@ekros.org.

## License

[Apache-2.0](LICENSE). The Recipe Ledger app is not covered by this license.
