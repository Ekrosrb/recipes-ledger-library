# Recipe Ledger library

Server side for shared libraries in the [Recipe Ledger](https://ekros.org/app/recipe-ledger/) Android app. Each shared
library lives in a Google project that its admin owns and pays for (expected cost: nothing for a family).

**In development.** Set up your own library storage with one command: follow the guide at
https://ekros.org/app/recipe-ledger/developers/ (it starts in Google Cloud Shell: `./setup.sh <project-id>`).
To clear the data of a test project and keep the project: `./uninstall.sh <project-id> --keep-project`.

Works with app ≥ 2.0.0 (API 1).

Tests and development scripts are in [dev/](dev/README.md). Security issues: [SECURITY.md](SECURITY.md). Other
questions: support@ekros.org. Provided as is, without warranty. [Apache-2.0](LICENSE); the app is not covered by it.
