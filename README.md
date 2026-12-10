# Recipe Ledger library

Server side for shared libraries in the Recipe Ledger Android app.

**Status: early development.** This repo only has the Firestore security rules and their tests.
There is nothing to deploy yet.

## What is here

| Path | What it is |
|---|---|
| `firestore.rules` | Who can read and write what in a library |
| `test/rules/` | Tests for the rules. They run on the local Firestore emulator |
| `vectors/` | Sample files copied from the app, so both sides read the same sync and encryption formats |
| `test/vectors/` | Tests that read those sample files |

Still to come: the Cloud Function, the setup and update scripts, and a guide for library admins.

## Run the tests

You need Node.js 24 and Java 21 or newer.

```
npm ci
npm test
```

`npm test` starts the emulator by itself. You don't need a Google login or a real Firebase project.

To run only part of it:

```
npm run test:vectors   # sample files, no emulator
npm run test:rules     # rules, on the emulator
```

## Update the sample files

```
scripts/dev/pull-vectors.sh <path-to-app-repo> <app-commit-or-tag>
```

`vectors/SOURCE.json` records which app commit they came from.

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
