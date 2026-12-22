# Contributing

Thanks for contributing to `sksync`.

## Local Setup

Requires [Bun](https://bun.sh) >= 1.1.0 and `git`.

```bash
bun install
bun run typecheck
bun test
bun run build
bun src/cli.ts validate . --strict
```

## Guidelines

- Keep runtime dependencies minimal (only `@clack/prompts` and `picocolors` for interactive TTY pickers).
- Keep strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, no `any`).
- Never hardcode org names, personal paths, or default tag/profile names in `src/`.
- Pass `env` explicitly into every `execFileSync` call and include a `timeout` for external CLIs.
- Align changes with the public [Agent Skills](https://agentskills.io/) and [Agent Plugins](https://agent-plugins.org/) specifications.
- Keep PRs small and focused; add tests under `tests/` using isolated temp `HOME` directories.
