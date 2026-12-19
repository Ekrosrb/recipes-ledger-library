# Recipe Ledger library

Server side for shared libraries in the [Recipe Ledger](https://ekros.org/app/recipe-ledger/) Android app. Shared
libraries are kept in a Google project that one person, the storage owner, creates, pays for and controls (expected
cost: nothing for a family).

Set up your own library storage with one command: follow the guide at https://ekros.org/app/recipe-ledger/developers/
(it starts in Google Cloud Shell: `./setup.sh <project-id>`).

Works with app ≥ 2.0.0 (API 1).

| App | This repo | Works? |
|---|---|---|
| 2.x | 1.x | Yes |
| 2.x | 0.4.0 or older (test versions) | No. Run `./update.sh <project-id> v1.0.0`, then `./setup.sh <project-id>` once, and scan the new QR in the app |
| 1.x | any | No. App 1.x has no shared libraries |

All 1.x versions work with app 2.0.0 and newer. An update from one 1.x version to a later one needs no new setup link, no
new secrets and no manual step, and your backup string stays valid. A change that breaks this will be version 2.0.0.

Tests and development scripts are in [dev/](dev/README.md). Security issues: [SECURITY.md](SECURITY.md). Other
questions: support@ekros.org.

Provided as is, without warranty. The storage owner is responsible for their storage, its security, its costs and who
has access to the project. The developer does not run, see or back up any library storage and is not responsible for
loss, disclosure, costs or outages of it. Every member's phone keeps a full copy; keep your own backups.
[Apache-2.0](LICENSE); the app is not covered by it.
