# Security

## Report a problem

Please report it privately, not in a public issue:

- GitHub: the Security tab of this repo, "Report a vulnerability", or
- email: support@ekros.org

Don't include secrets, keys, a backup string or other people's data. The key fingerprints and the health check output of `setup.sh` are safe to share. This is a small volunteer project. We try to reply within a few
days. There is no bounty.

## What is secret

Each storage owner's project holds two secrets, `RL_KEK` and `RL_UID_KEY`, and a **backup string** that contains both.
`setup.sh` shows the backup string once, when it makes the secrets (and again with `--backup`). Keep it in a password
manager. Never paste it in an issue, a chat or a log. The scripts make the secrets on your machine, pass them to Secret
Manager through pipes, and never put them in command arguments, files or Terraform state. The API key in the setup link
is public by design; the creator code in it works once and expires after 7 days.

The keys in `dev/vectors/keys/v1` are published test keys. The function refuses them outside the emulator.

## Supported versions

Only the latest release. Development releases (`0.x`) are not supported.
