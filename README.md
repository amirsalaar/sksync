# sksync

[![CI](https://github.com/amirsalaar/sksync/actions/workflows/ci.yml/badge.svg)](https://github.com/amirsalaar/sksync/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/sksync-cli)](https://www.npmjs.com/package/sksync-cli)
[![Release](https://img.shields.io/github/v/release/amirsalaar/sksync)](https://github.com/amirsalaar/sksync/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An opinionated, symlink-first CLI for syncing remote **[Agent Skills](https://agentskills.io/)** and **[Agent Plugins](https://agent-plugins.org/)** (v1.0/v1.1) across AI coding harnesses (`codex`, `claude-code`, `pi`, `hermes`, `cursor`, `opencode`, `antigravity`) without copying files or double-loading skills.

## Why sksync

Teams running multiple coding agents hit the same four problems:

1. **Copy drift across harnesses:** Installing skills separately in Claude Code, Codex, Pi, Hermes, and Antigravity creates duplicated folders, stale caches, and divergent versions.
2. **Plugin vs. skill collisions:** Claude plugins deliver hooks, subagents, slash commands, LSPs, and MCPs alongside skills. Symlinking the same skill into `~/.claude/skills` double-loads it. Enabling skill-only Codex plugins duplicates `~/.agents/skills`.
3. **No machine profiles or repo layers:** Every laptop loads every skill globally, blowing context budgets.
4. **No cross-harness health check:** Broken hooks, orphaned symlinks, duplicate skill names, and stale caches go unnoticed.

`sksync` applies the core pattern behind Uber's `aifx` strictly to skills and plugins:

![sksync high-level architecture](docs/architecture.svg)

*Each remote repository is shallow-cloned once into `~/.local/share/sksync/repos` with its commit SHA pinned in `sksync.lock.json`, then symlinked into the single canonical `~/.agents/skills` root (earlier sources win on name conflicts; existing non-symlink directories are backed up before replacing; unmanaged third-party skills are preserved). Codex, Pi, and OpenCode read `~/.agents/skills` natively, Hermes adds it via `skills.external_dirs` without touching bundled defaults, Antigravity registers it in `~/.gemini/config/skills.json`, and Claude Code skips or prunes symlinks for any skill already delivered by an enabled Claude plugin.*

## Quickstart

Install via **npm / pnpm / Bun** (requires Node.js >= 18 or [Bun](https://bun.sh) >= 1.1.0, plus `git`), or download prebuilt standalone binaries (**Linux x64**, Apple-signed & notarized **macOS ARM64** and **macOS Intel x64**) from [GitHub Releases](https://github.com/amirsalaar/sksync/releases).

The npm package is **`sksync-cli`**; the installed CLI command is **`sksync`**.

```bash
# Run without installing (npm / pnpm / Bun)
npx sksync-cli init
pnpx sksync-cli init
bunx sksync-cli init

# Or install globally
npm install -g sksync-cli
# pnpm add -g sksync-cli
# bun add -g github:amirsalaar/sksync

# 1. Initialize ~/.config/sksync/config.json (auto-detects installed harnesses)
sksync init

# 2. Add remote marketplaces or skill repos
sksync add org/team-ai-toolkit --profile dev --claude-plugins --antigravity-plugins
sksync add you/personal-configs --profile core
sksync add openclaw/gogcli

# 3. Audit all harnesses for duplicates, broken symlinks/hooks, stale caches, budget
sksync doctor
```

## Install for Coding Agents

Give this instruction to Claude Code, Codex, Pi, Hermes, Cursor, OpenCode, or Antigravity to install `sksync` and its bundled skill (`skills/sksync/SKILL.md`):

> Install `sksync` globally (`npm install -g sksync-cli` or `bun add -g github:amirsalaar/sksync`, then verify `sksync --version`). Initialize `~/.config/sksync/config.json` with `sksync init`, install the `sksync` skill via `sksync add amirsalaar/sksync`, and run `sksync doctor` to verify all harnesses.

Or install just the skill with `npx skills`:

```bash
npx --yes skills add amirsalaar/sksync -g
```

See [AGENTS.md](AGENTS.md) for agent setup and contributor guidelines.

### Bundled Skills (`sksync`, `skill-audit`, `migrate-to-sksync`)

`sksync` ships three lightweight skills under `skills/`:
- **`sksync`** — teaches coding agents to install, configure, sync, and troubleshoot `sksync`.
- **`skill-audit`** (optional) — 6-point audit rubric to catch generic fluff, dated patterns, broken scripts, security risks, and low-ROI skills before keeping them.
- **`migrate-to-sksync`** (optional) — gated inventory, diff, backup, approval, and rollback workflow for migrating messy multi-harness skills/plugins into `sksync`.

Install only what you want with `--skill sksync`, `--skill skill-audit`, or `--skill migrate-to-sksync`.

## Commands

| Command | Description |
| --- | --- |
| `sksync init [-p\|-g] [--harnesses ...]` | Create global `config.json` or project `.sksync.json` |
| `sksync add [-p\|-g] <repo> [options]` | Add a GitHub repo (`owner/repo`), git URL, or local path and sync (supports `--claude-plugins`, `--antigravity-plugins`, `--codex-plugins` for non-skill plugins without duplicating skills) |
| `sksync remove [-p\|-g] <alias\|repo>` | Remove a source and prune its managed symlinks |
| `sksync sync [-p\|-g] [--dry-run] [--tag t1,t2] [--frozen-lockfile]` | Reconcile all sources, symlinks, and harness adapters |
| `sksync update [-p\|-g] [alias]` | Pull latest commits for remote sources, update lockfile, and re-sync |
| `sksync list [-p\|-g] [--json]` | Display sources, pinned SHAs, and managed symlinks |
| `sksync doctor [-p\|-g] [--strict] [--json]` | Audit broken symlinks, duplicates, broken hooks, stale caches, source portability, and prompt budget |
| `sksync validate [path] [--strict] [--json]` | Lint a marketplace/skills repo in CI (`SKILL_ONLY_PLUGIN`, `NON_PORTABLE_COMMANDS`, `HOOK_PATH_NOT_PORTABLE`, `PLUGIN_ROOT_DOT`, `MISSING_AGENT_PLUGINS_MANIFEST`, skill hygiene) |
| `sksync self-update [--ref <tag\|main>]` | Preflight-check and update global `sksync` to the latest GitHub Release (with automatic rollback on failure) |

### Global vs. Project Scope (`-g` / `-p`)

![sksync global vs project scope and immutable per-SHA worktrees](docs/project-vs-global.svg)

*Global sync links directly from the shared repo store into `~/.agents/skills`, while project scope (`-p`) and `--frozen-lockfile` link into immutable detached worktrees per commit SHA so two repos pinning different versions never clobber each other or global skills. `.sksync.state.json` and sksync-managed symlinks are kept in a delimited `# sksync-managed` `.gitignore` block so hand-authored repo skills stay tracked.*

- **Shared repo store (`~/.local/share/sksync/repos/`):** Each remote repo is cloned once per machine.
- **Immutable per-SHA checkouts (`~/.local/share/sksync/checkouts/<repo>/<sha>/`):** Project scope (and `--frozen-lockfile`) symlinks into immutable Git worktrees so two projects pinning different commits never mutate each other or global skills.
- **Project scope (`-p` / `--project`):** Writes `<repo>/.sksync.json`, `<repo>/.sksync.lock.json`, and gitignored `<repo>/.sksync.state.json`. Maintains a delimited `# sksync-managed:start/end` block in `<repo>/.gitignore` covering only managed symlinks so hand-authored skills stay tracked. Uses portable relative links (`../../.agents/skills/<skill>`) for Claude Code and Cursor; Codex, Pi, and OpenCode read `.agents/skills/` natively; Hermes is global-only and skipped cleanly.
- **Automatic scope selection:**
  - Inside a Git repo without `-p`/`-g`, `init`/`add`/`remove` prompt interactively (`[P/g]`) on a TTY and fail clearly in non-interactive shells/CI.
  - `sync`/`update`/`list`/`doctor` automatically target project scope when `<repo>/.sksync.json` exists (pass `-g` to force global).

## Configuration

Global config lives at `~/.config/sksync/config.json`. Repositories use an isolated `<repo>/.sksync.json` (plus `<repo>/.sksync.lock.json`) for project-scoped skills and plugins pinned to immutable per-SHA worktrees — it does not merge additively onto global `config.json`.

```json
{
  "version": 1,
  "harnesses": ["codex", "claude-code", "pi", "hermes"],
  "tags": ["work"],
  "sources": [
    {
      "alias": "personal",
      "repo": "you/personal-configs",
      "profiles": ["core"],
      "claudePlugins": ["core-skills", "specialist-agents"]
    },
    {
      "alias": "team",
      "repo": "acme-org/ai-toolkit",
      "profiles": ["dev", "biz"],
      "whenTags": ["work"],
      "claudePlugins": ["acme-dev-plugin", "acme-business-plugin"]
    },
    {
      "alias": "gogcli",
      "repo": "openclaw/gogcli"
    }
  ],
  "exclude": [],
  "projectExternalSkills": true
}
```

- **`tags` / `whenTags` (machine gating):** arbitrary user-defined tags that turn entire sources on or off per machine (sources without `whenTags` are always active).
- **`profiles` (marketplace bundles):** optional named bundles declared by a repository in `catalog/marketplace.json` or `catalog/profiles.json`. Omit `profiles` to install all skills discovered in a repo.

### Conflict precedence

Sources are evaluated in order. If two sources ship a skill with the same name (for example `prd`), the earlier source wins deterministically and `sksync` prints the conflict notice.

## Cross-Harness Native Plugins & Deduplication

![sksync cross-harness native plugin routing and deduplication](docs/native-plugin-dedup.svg)

*When opting into native plugins (`--claude-plugins`, `--antigravity-plugins`, `--codex-plugins`, or `nativePlugins`), `sksync` inspects each plugin's actual per-harness payload. Skill-only wrappers are never registered natively for Antigravity or Codex (`~/.agents/skills` serves them once). Claude Code skips/prunes duplicate symlinks in `~/.claude/skills`, Antigravity registers `plugins.json` and automatically adds plugin skill names to `exclude` in `skills.json`, and Codex reports shadowed skill names without editing `~/.codex/config.toml`.*

## Dual-Purpose Marketplace Compatibility

Any repository works with zero custom lock-in. `sksync` natively discovers:

- **Agent Plugins (v1.0 / v1.1):** `catalog/marketplace.json` + `plugins/<name>/plugin.json` + `skills/<name>/SKILL.md` (`https://agent-plugins.org/`)
- **Agent Skills repos:** `skills/<name>/SKILL.md`, `.agents/skills/<name>/SKILL.md`, top-level `<name>/SKILL.md`, or single-skill root `SKILL.md` (`https://agentskills.io/`)
- **Claude Code marketplaces:** `.claude-plugin/marketplace.json`
- **Codex marketplaces:** `.agents/plugins/marketplace.json`

Marketplaces can optionally declare named profiles inside `catalog/marketplace.json` (or `catalog/profiles.json`):

```json
{
  "profiles": {
    "dev": {
      "description": "Engineering workflows and agents",
      "plugins": ["acme-dev-plugin", "llm-wiki"],
      "claudePlugins": ["acme-dev-plugin", "llm-wiki"]
    }
  }
}
```

## Development

```bash
bun test
bun run typecheck
bun run build
```

## License

MIT
