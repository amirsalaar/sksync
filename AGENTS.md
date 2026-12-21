# sksync — Agent Instructions

`sksync` is a zero-dependency TypeScript + Bun CLI that syncs remote **[Agent Skills](https://agentskills.io/)** and **[Agent Plugins](https://agent-plugins.org/)** (v1.0/v1.1) across `codex`, `claude-code`, `pi`, `hermes`, `cursor`, `opencode`, and `antigravity` via one canonical `~/.agents/skills` symlink root (and isolated `.agents/skills` per project with `-p`).

## Installing `sksync` (for Coding Agents)

```bash
# 1. Ensure Bun >= 1.1.0 is available
command -v bun >/dev/null 2>&1 || curl -fsSL https://bun.sh/install | bash

# 2. Install sksync globally from GitHub
bun add -g github:amirsalaar/sksync

# 3. Verify CLI is on PATH
sksync --version

# 4. Initialize and install the bundled sksync skill (add --skill sksync to omit optional skill-audit)
sksync init
sksync add amirsalaar/sksync
```

If `~/.bun/bin` is missing from `PATH`, add `export PATH="$HOME/.bun/bin:$PATH"` to the shell profile before running step 3. Update later with `sksync self-update`.

## Repository Layout

```text
src/
  cli.ts         # CLI entrypoint & dispatch (init, add, remove, sync, update, list, doctor, validate, self-update)
  config.ts      # Config, lockfile, and state loaders/validators (global config.json, isolated project .sksync.json)
  discovery.ts   # Repo scanner (Agent Plugins 1.0/1.1, Claude/Codex marketplaces, plain Agent Skills repos)
  doctor.ts      # Cross-harness audit + shared validateMarketplaceRepo() portability linter
  git.ts         # Shallow clone/fetch store (~/.local/share/sksync/repos) + immutable per-SHA worktrees
  harnesses.ts   # Adapters (codex, claude-code, pi, hermes, cursor, opencode, antigravity) with plugin dedup
  linker.ts      # Idempotent symlink reconciliation, backups, and managed .gitignore blocks
  paths.ts       # XDG, global, and project directory path resolution
  resolver.ts    # Machine tags (whenTags), marketplace profiles, nativePlugins gating, conflict precedence
  types.ts       # Strict domain types (zero `any`)
  update.ts      # Cached, fail-silent GitHub Release check and safe self-update with rollback
skills/
  sksync/        # Bundled Agent Skill for installing and operating sksync
  skill-audit/   # Optional Agent Skill for auditing skill quality, currency, safety, and prompt-budget ROI
schemas/         # JSON Schema for config.json and .sksync.json
tests/           # Unit + isolated-HOME end-to-end tests
docs/            # Exported static Archify SVG diagrams for README
```

## Coding Rules

- Keep runtime dependencies at zero (Bun + Node built-ins only).
- Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, zero `any`).
- Never hardcode org names, personal paths, or default tag/profile names in `src/`.
- Pass `env` explicitly into every `execFileSync` subprocess call so isolated-HOME tests never touch real user configs.
- Add `timeout` to external CLI calls and avoid spawning subprocesses when local state already proves work is complete.

## Verification Commands

Run all checks before committing:

```bash
bun run typecheck
bun test
bun run build
bun src/cli.ts validate . --strict
npx --yes skills add . --list
```
