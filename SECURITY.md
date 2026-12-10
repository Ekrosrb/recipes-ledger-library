# Security

## Report a problem

Please report it privately, not in a public issue:

- GitHub: the Security tab of this repo, "Report a vulnerability", or
- email: support@ekros.org

Don't include secrets, keys, a backup string or other people's data. The key fingerprints the setup scripts print are safe to share. This is a small volunteer project. We try to reply within a few
days. There is no bounty.

## What is secret

Each admin's project holds two secrets, `RL_KEK` and `RL_UID_KEY`, and a backup string that contains both. The keys in
`vectors/keys/v1` are published test keys. The function refuses them outside the emulator.

## Supported versions

Only the latest release. Development releases (`0.x`) are not supported.
