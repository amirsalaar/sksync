# sksync — Agent Instructions

`sksync` is a lightweight TypeScript CLI (Node.js >= 18 or Bun >= 1.1.0; UI-only runtime deps: `@clack/prompts` and `picocolors`) that syncs remote **[Agent Skills](https://agentskills.io/)** and **[Agent Plugins](https://agent-plugins.org/)** (v1.0/v1.1) across `codex`, `claude-code`, `pi`, `hermes`, `cursor`, `opencode`, `antigravity`, and `github-copilot` via one canonical `~/.agents/skills` symlink root (and isolated `.agents/skills` per project with `-p`).

## Installing `sksync` (for Coding Agents)

The npm package name is **`sksync-cli`** (CLI command: **`sksync`**):

```bash
# Option 1: npm / pnpm (requires Node.js >= 18)
npm install -g sksync-cli
# or zero-install: npx sksync-cli --version / pnpx sksync-cli --version / bunx sksync-cli --version

# Option 2: Bun from GitHub (requires Bun >= 1.1.0)
command -v bun >/dev/null 2>&1 || curl -fsSL https://bun.sh/install | bash
bun add -g github:amirsalaar/sksync

# Verify CLI is on PATH
sksync --version

# Initialize and install the bundled sksync skill (add --skill sksync to omit optional skill-audit)
sksync init
sksync add amirsalaar/sksync
```

If `~/.bun/bin` is missing from `PATH`, add `export PATH="$HOME/.bun/bin:$PATH"` to the shell profile. Update global Bun, npm, or pnpm installs with `sksync self-update`.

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
  prompts.ts     # Interactive @clack/prompts harness/skill/plugin pickers and ASCII banner (TTY only)
  resolver.ts    # Machine tags (whenTags), marketplace profiles, nativePlugins gating, conflict precedence
  types.ts       # Strict domain types (zero `any`)
  update.ts      # Cached, fail-silent GitHub/npm update check and safe self-update (Bun, npm, pnpm) with rollback
skills/
  sksync/             # Bundled Agent Skill for installing and operating sksync
  skill-audit/        # Optional Agent Skill for fleet sweeps (budget/duplicates/usage) and 6-point quality/safety audits
  migrate-to-sksync/  # Optional Agent Skill for safely migrating existing multi-harness setups into sksync
schemas/         # JSON Schema for config.json and .sksync.json
tests/           # Unit + isolated-HOME end-to-end tests
docs/            # Exported static Archify SVG diagrams for README
```

## Coding Rules

- Keep runtime dependencies minimal (only `@clack/prompts` and `picocolors` for interactive TTY pickers).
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
bun run build:npm
node dist/cli.js validate . --strict
npx --yes skills add . --list
```
