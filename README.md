# sksync

[![CI](https://github.com/amirsalaar/sksync/actions/workflows/ci.yml/badge.svg)](https://github.com/amirsalaar/sksync/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/sksync-cli)](https://www.npmjs.com/package/sksync-cli)
[![Release](https://img.shields.io/github/v/release/amirsalaar/sksync)](https://github.com/amirsalaar/sksync/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Sync remote [Agent Skills](https://agentskills.io/) and [Agent Plugins](https://agent-plugins.org/) (v1.0/v1.1) across `codex`, `claude-code`, `pi`, `hermes`, `cursor`, `opencode`, `antigravity`, and `github-copilot` from one symlinked directory (`~/.agents/skills`), without copying files or double-loading skills.

## Quickstart (about 1 minute)

The npm package is `sksync-cli`. The installed command is `sksync`. Requires Node.js >= 18 or [Bun](https://bun.sh) >= 1.1.0, plus `git`. Unsigned standalone binaries (`linux-x64`, `darwin-arm64`, `darwin-x64`) are also on [GitHub Releases](https://github.com/amirsalaar/sksync/releases).

1. Run once or install globally:

   ```bash
   # No install
   npx sksync-cli init
   pnpx sksync-cli init
   bunx sksync-cli init

   # Or install globally
   npm install -g sksync-cli
   # pnpm add -g sksync-cli
   # bun add -g github:amirsalaar/sksync
   ```

2. Add your repos or marketplaces (drop `--claude-plugins` / `--antigravity-plugins` if you only want skills):

   ```bash
   sksync add org/team-ai-toolkit --profile dev --claude-plugins --antigravity-plugins
   sksync add you/personal-configs --profile core
   sksync add openclaw/gogcli
   ```

3. Verify every harness:

   ```bash
   sksync doctor
   ```

## Install with a coding agent

Paste this into Claude Code, Codex, Pi, Hermes, Cursor, OpenCode, or Antigravity:

> Install `sksync` for me by reading https://raw.githubusercontent.com/amirsalaar/sksync/main/llms.txt

To install only the skills without the CLI:

```bash
npx --yes skills add amirsalaar/sksync -g
```

See [AGENTS.md](AGENTS.md) for contributor setup.

## Why sksync

Running multiple coding agents usually breaks in four ways:

1. Copying skills into each agent's folder creates drift, stale caches, and mismatched versions.
2. Installing a Claude plugin and symlinking its skill into `~/.claude/skills` double-loads it. Skill-only Codex plugins duplicate `~/.agents/skills`.
3. Installing every skill globally bloats every session's context budget.
4. Broken hooks, dead symlinks, and duplicate skill names go unnoticed.

![sksync high-level architecture](docs/architecture.svg)

`sksync` shallow-clones each repo once into `~/.local/share/sksync/repos`, pins its commit SHA in `sksync.lock.json`, and symlinks skills into `~/.agents/skills`. Non-symlink folders that collide are backed up before replacement, and unmanaged third-party skills stay alone. Codex, Pi, OpenCode, and GitHub Copilot read `~/.agents/skills` directly. Hermes adds it to `skills.external_dirs` without touching bundled defaults. Antigravity registers it in `~/.gemini/config/skills.json`. Claude Code skips or prunes symlinks already provided by enabled Claude plugins.

## Bundled skills

Select individual skills with `--skill <name>`:

- `sksync`: install, configure, sync, and troubleshoot `sksync`.
- `skill-audit` (optional): 6-point check for fluff, outdated patterns, broken scripts, security issues, and prompt-budget cost.
- `migrate-to-sksync` (optional): gated inventory, diff, backup, approval, and rollback workflow for moving an existing setup into `sksync`.

## Commands

| Command | Purpose |
| --- | --- |
| `sksync init [-p\|-g] [--harnesses ...]` | Create global `config.json` or project `.sksync.json` (asks which harnesses on TTY) |
| `sksync add [-p\|-g] <repo> [options]` | Add a repo and sync (interactive picker on TTY; pass `--all` or filters to skip) |
| `sksync remove [-p\|-g] <alias\|repo>` | Remove a source and prune its symlinks and lockfile entry |
| `sksync sync [-p\|-g] [--dry-run] [--tag t1,t2] [--frozen-lockfile]` | Reconcile sources, symlinks, and harness adapters |
| `sksync update [-p\|-g] [alias]` | Fetch latest commits, update lockfile, and re-sync |
| `sksync list [-p\|-g] [--json]` | Show sources, pinned SHAs, and managed symlinks |
| `sksync doctor [-p\|-g] [--strict] [--json]` | Audit symlinks, duplicates, hooks, caches, portability, and budget |
| `sksync validate [path] [--strict] [--json]` | Lint a marketplace or skills repo in CI |
| `sksync prune [--dry-run] [--json]` | Remove orphaned `repos/` and stale `checkouts/` not referenced by global or known projects |
| `sksync completion <zsh\|bash\|fish>` | Print shell tab-completion script (`eval "$(sksync completion zsh)"`) |
| `sksync self-update [--ref <tag\|main>]` | Update global Bun, npm, or pnpm `sksync` (checks GitHub and npm, rolls back on failure) |

`add` flags for native plugins: `--claude-plugins`, `--antigravity-plugins`, `--codex-plugins`.

`validate` checks: `SKILL_ONLY_PLUGIN`, `NON_PORTABLE_COMMANDS`, `HOOK_PATH_NOT_PORTABLE`, `PLUGIN_ROOT_DOT`, `MISSING_AGENT_PLUGINS_MANIFEST`, and skill frontmatter/length rules.

## Global vs. project scope (`-g` / `-p`)

![sksync global vs project scope and immutable per-SHA worktrees](docs/project-vs-global.svg)

Global sync links from the shared repo store into `~/.agents/skills`. Project scope (`-p`) and `--frozen-lockfile` link into immutable detached Git worktrees under `~/.local/share/sksync/checkouts/<repo>/<sha>/`, so two repos pinned to different commits never affect each other or global skills.

- Project scope writes `<repo>/.sksync.json`, `<repo>/.sksync.lock.json`, and gitignored `<repo>/.sksync.state.json`.
- A delimited `# sksync-managed:start/end` block in `<repo>/.gitignore` ignores only managed symlinks. Hand-authored repo skills stay tracked.
- Claude Code and Cursor get relative links (`../../.agents/skills/<skill>`). Codex, Pi, OpenCode, Antigravity, and GitHub Copilot read `.agents/skills/` directly. Hermes is global only and skipped in projects.
- Inside a Git repo without `-p` or `-g`, `init`, `add`, and `remove` prompt `[P/g]` on a TTY and fail in non-interactive shells.
- `sync`, `update`, `list`, and `doctor` pick project scope automatically when `<repo>/.sksync.json` exists. Pass `-g` to force global.

## Configuration

Global config lives at `~/.config/sksync/config.json`. Project `.sksync.json` files are isolated per repository (with their own `.sksync.lock.json`) and do not merge onto global `config.json`.

```json
{
  "version": 1,
  "harnesses": ["codex", "claude-code", "pi", "hermes", "antigravity"],
  "tags": ["work"],
  "sources": [
    {
      "alias": "personal",
      "repo": "you/personal-configs",
      "profiles": ["core"],
      "claudePlugins": ["core-skills", "specialist-agents"],
      "nativePlugins": { "antigravity": true }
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

- `tags` and `whenTags` turn entire sources on or off per machine. Sources without `whenTags` stay active everywhere.
- `profiles` expand optional named bundles declared in a repo's `catalog/marketplace.json` or `catalog/profiles.json`. Omit `profiles` to install every discovered skill.
- `sksync` evaluates sources in order. When two sources ship the same skill name, the earlier source wins and `sksync` prints the conflict.

## Native plugins without duplicate skills

![sksync cross-harness native plugin routing and deduplication](docs/native-plugin-dedup.svg)

With `--claude-plugins`, `--antigravity-plugins`, `--codex-plugins`, or `nativePlugins`, `sksync` checks each plugin's non-skill payload per harness:

- Skill-only wrappers stay in `~/.agents/skills` and are skipped as native plugins for Antigravity and Codex.
- Claude Code skips or prunes matching symlinks in `~/.claude/skills`. If `claude plugin install` fails, `sksync` falls back to symlinking those skills. Already-installed plugins are skipped in memory.
- Antigravity registers non-skill plugins in `plugins.json` and adds their skill names to `exclude` in `skills.json`.
- Codex installs opted-in non-skill plugins and prints shadowed skill names without editing `~/.codex/config.toml`.

## Supported repository formats

`sksync` discovers these layouts with no custom lock-in:

- [Agent Plugins](https://agent-plugins.org/) (v1.0/v1.1): `catalog/marketplace.json` + `plugins/<name>/plugin.json` + `skills/<name>/SKILL.md`
- [Agent Skills](https://agentskills.io/) repos: `skills/<name>/SKILL.md`, `.agents/skills/<name>/SKILL.md`, top-level `<name>/SKILL.md`, or a root `SKILL.md`
- Claude Code marketplaces: `.claude-plugin/marketplace.json`
- Codex marketplaces: `.agents/plugins/marketplace.json`

Optional profile format inside `catalog/marketplace.json` or `catalog/profiles.json`:

```json
{
  "profiles": {
    "dev": {
      "description": "Engineering workflows and agents",
      "plugins": ["acme-dev-plugin", "llm-wiki"],
      "claudePlugins": ["acme-dev-plugin", "llm-wiki"],
      "antigravityPlugins": ["acme-dev-plugin"]
    }
  }
}
```

## Development

```bash
bun test
bun run typecheck
bun run build
bun run build:npm
node dist/cli.js validate . --strict
```

## License

MIT
