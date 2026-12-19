# sksync — Agent Instructions

`sksync` is a zero-dependency TypeScript + Bun CLI that manages remote Agent Skills and plugins across `codex`, `claude-code`, `pi`, `hermes`, `cursor`, and `opencode` via one symlinked canonical root (`~/.agents/skills`).

## Installing `sksync` (for Coding Agents)

When setting up `sksync` on any machine:

```bash
# 1. Ensure Bun >= 1.1.0 is available
command -v bun >/dev/null 2>&1 || curl -fsSL https://bun.sh/install | bash

# 2. Install sksync globally from GitHub
bun add -g github:amirsalaar/sksync

# 3. Verify CLI is on PATH
sksync --version

# 4. (Optional) Install the bundled sksync skill so agents know the full workflow
sksync init
sksync add amirsalaar/sksync
```

If `~/.bun/bin` is missing from `PATH`, add `export PATH="$HOME/.bun/bin:$PATH"` to the shell profile before running step 3.

## Repository Layout

```text
src/
  cli.ts         # CLI entrypoint & command dispatch (init, add, remove, sync, update, list, doctor)
  config.ts      # Layered config loader/validator (~/.config/sksync/config.json + repo .sksync.json)
  discovery.ts   # Universal repo scanner (Agent Plugins 1.0, Claude/Codex marketplaces, plain skills/)
  doctor.ts      # Cross-harness audit (broken symlinks/hooks, plugin duplicates, stale caches, budget)
  git.ts         # Remote-first shallow clone/fetch store (~/.local/share/sksync/repos) + SHA pinning
  harnesses.ts   # Harness adapters (codex, claude-code w/ plugin dedup, pi, hermes, cursor, opencode)
  linker.ts      # Idempotent symlink reconciliation with backups and managed-state pruning
  paths.ts       # XDG & harness directory path resolution
  resolver.ts    # Machine tags (whenTags), marketplace profiles, excludes, deterministic conflict resolution
  types.ts       # Strict domain types (no `any`)
skills/sksync/   # Bundled Agent Skill teaching agents how to install and operate sksync
schemas/         # JSON Schema for config.json and .sksync.json
tests/           # Unit + isolated-HOME end-to-end integration tests
docs/            # Exported static SVG architecture diagram for README
```

## Coding Rules

- Keep runtime dependencies at zero (Bun + Node built-ins only).
- Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, zero `any`).
- Never hardcode org names, personal paths, or default tag/profile names in `src/`.
- Pass `env` explicitly into every subprocess call (`execFileSync`) so isolated-HOME tests never touch real user configs.

## Verification Commands

Run all checks before committing:

```bash
bun run typecheck
bun test
bun run build
npx --yes skills add . --list
```
