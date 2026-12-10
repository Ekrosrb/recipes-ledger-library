# Changelog

Each release lists the API version it serves, the app versions it works with, and the app commit its sample files
come from.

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
