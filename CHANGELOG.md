# Changelog

Each release lists the API version it serves, the app versions it works with, and the app commit its sample files
come from.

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
