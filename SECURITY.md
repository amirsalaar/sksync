# Security Policy

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories on [`amirsalaar/sksync`](https://github.com/amirsalaar/sksync/security/advisories/new) instead of opening a public issue.

## Security Model

- `sksync` clones Git repositories and creates symlinks into local harness directories; only add repositories you trust.
- Never commit tokens or credentials in `config.json`, `.sksync.json`, or `sksync.lock.json`.
- `self-update` validates explicit git refs strictly, verifies they exist on GitHub before removing the installed package, and attempts automatic rollback on failure.
- Third-party skills can instruct agents to execute commands — inspect them (or run the optional `skill-audit` skill) before installing.
