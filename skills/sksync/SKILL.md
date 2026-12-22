---
name: sksync
description: >-
  Use when setting up, syncing, updating, or troubleshooting remote Agent Skills and plugins
  across Claude Code, Codex, Pi, Hermes, Cursor, OpenCode, or Antigravity—including
  marketplaces, machine tags, profiles, version pinning, project-scoped skills, duplicate
  warnings, broken symlinks, or repo portability checks.
license: MIT
---

# sksync

Keep one canonical `~/.agents/skills` symlink root fed by remote Git repositories, projected cleanly into every coding harness without copying files or double-loading plugin-owned skills.

## Core Mental Model

- **Repo store (`~/.local/share/sksync/repos/`):** Each remote source (`owner/repo`, SSH/HTTPS URL, or local path) is shallow-cloned once and pinned by commit SHA in `~/.config/sksync/sksync.lock.json`. Removed sources are pruned from the lockfile automatically.
- **Canonical root (`~/.agents/skills/`):** Managed skills are symlinks into the repo store. Earlier sources in `config.json` win deterministically on name conflicts. Colliding non-symlink folders are backed up before replacing; unmanaged third-party skills stay untouched.
- **Global (`-g`) vs. Project (`-p`):**
  - Global uses `~/.config/sksync/{config.json,sksync.lock.json}` and links into `~/.agents/skills/`.
  - Project (`-p`) is **isolated** (not an additive overlay onto global config): writes `<repo>/{.sksync.json,.sksync.lock.json,.sksync.state.json}`, uses immutable per-SHA worktrees in `~/.local/share/sksync/checkouts/<repo>/<sha>/`, and keeps `.sksync.state.json` + managed symlinks inside a delimited `# sksync-managed` `.gitignore` block.
- **Harness projections:**
  - `codex`, `pi`, `opencode`: read `~/.agents/skills` (and project `.agents/skills/`) natively.
  - `hermes`: adds `~/.agents/skills` to `skills.external_dirs`; bundled `~/.hermes/skills` defaults stay untouched (global-only; skipped in project scope).
  - `antigravity`: registers `~/.agents/skills` in `~/.gemini/config/skills.json` globally (preserving existing `inherits`/`entries`); reads `.agents/skills/` natively in projects. With `--antigravity-plugins` (or `nativePlugins.antigravity`), registers non-skill plugins in `plugins.json` and auto-excludes their skill names in `skills.json` so zero skills duplicate.
  - `claude-code`: installs opted-in Claude plugins (hooks, agents, commands, MCPs) and skips or prunes matching symlinks in `~/.claude/skills`. Already-installed/enabled plugins are skipped in memory (no repeated CLI calls).
  - `cursor`: symlinks from `~/.agents/skills` (or relative `../../.agents/skills/*` in project scope).
- **`tags` vs. `profiles`:**
  - `tags` / `whenTags` (`--tag`, `--when-tag`): machine-level activation gates that turn entire sources on or off. Sources without `whenTags` are always active.
  - `profiles` (`--profile` on `add`): optional named bundles declared inside a marketplace's `catalog/marketplace.json` or `catalog/profiles.json`. Omit `--profile` to include all discovered skills.

## 1. Check or Install `sksync`

```bash
command -v sksync && sksync --version
```

If missing, install globally via npm/pnpm/Bun (npm package: `sksync-cli`, CLI command: `sksync`):

```bash
# Node.js >= 18 (npm / pnpm) or zero-install (npx / pnpx / bunx sksync-cli)
npm install -g sksync-cli
# or via Bun directly from GitHub:
command -v bun >/dev/null 2>&1 || curl -fsSL https://bun.sh/install | bash
bun add -g github:amirsalaar/sksync
sksync --version
```

Update Bun-global installs with `sksync self-update` (supports `--ref <tag|main>`, preflight-checks GitHub, and rolls back automatically on install failure), or `npm install -g sksync-cli@latest` / `pnpm add -g sksync-cli@latest`.

## 2. Bootstrap a New Machine

1. Initialize `~/.config/sksync/config.json` (auto-detects installed harnesses, or pass `--harnesses` explicitly):

   ```bash
   sksync init --harnesses codex,claude-code,pi,hermes,antigravity
   ```

2. Add remote skill repos or marketplaces. Preview with `--dry-run` on machines that already have manual skills:

   ```bash
   # Plain skills repo (all skills)
   sksync add openclaw/gogcli --dry-run
   sksync add openclaw/gogcli

   # Dual-purpose marketplace with profiles, tag gate, and non-skill native plugins
   sksync add acme-org/ai-toolkit --alias team --profile dev,biz --when-tag work --claude-plugins --antigravity-plugins

   # Sparse-checkout one skill from a large monorepo
   sksync add owner/monorepo --sparse skills/<name> --skill <name>
   ```

   Only opt into `--codex-plugins` for rich Codex plugins (hooks/MCP/scripts): `codex-cli` has no `skills.json` `exclude` filter, so `sksync` notes shadowed skill names without editing `~/.codex/config.toml`.

3. Sync and audit (optionally pass `--skill sksync` when adding `amirsalaar/sksync` to omit the bundled `skill-audit` skill):

   ```bash
   sksync sync --dry-run --tag work
   sksync sync --tag work
   sksync doctor
   ```

## 3. Day-to-Day Operations

| Goal | Command |
| --- | --- |
| Pull latest commits and re-sync | `sksync update [-p\|-g] [alias]` |
| Reproduce exact lockfile SHAs | `sksync sync [-p\|-g] --frozen-lockfile` |
| Sync without network calls | `sksync sync [-p\|-g] --offline` (skips missing remote plugin installs) |
| Inspect sources, SHAs, and links | `sksync list [-p\|-g] [--json]` |
| Remove a source and prune links/lockfile | `sksync remove [-p\|-g] <alias>` |
| Lint a marketplace/skills repo in CI | `sksync validate [path] [--strict] [--json]` |
| Fail on doctor warnings too | `sksync doctor [-p\|-g] --strict` |
| Self-update global CLI | `sksync self-update [--ref <tag\|main>]` |

Always prefer `--dry-run` before running `sync` or `remove` on a machine with pre-existing manual skills.

## 4. Authoring Compatible Marketplaces

Read [references/marketplace-authoring.md](references/marketplace-authoring.md) when structuring a repository for `sksync`, Claude Code, Codex, Antigravity, Pi, and `npx skills`.

## 5. Error Recovery

| Symptom / Code | Cause | Fix |
| --- | --- | --- |
| `sksync: command not found` | `~/.bun/bin` missing from `PATH` | Export `PATH="$HOME/.bun/bin:$PATH"` in `~/.zshenv` or `~/.bashrc`. |
| `git clone` fails on private `owner/repo` | Missing Git HTTPS auth | Run `gh auth setup-git`, or pass `git@github.com:owner/repo.git`. |
| `CLAUDE_PLUGIN_DUPLICATE` | Symlink in `~/.claude/skills` shadows enabled Claude plugin | Run `sksync sync` to unlink the duplicate symlink automatically. |
| `CODEX_PLUGIN_DUPLICATE` | Skill-only Codex plugin duplicates `~/.agents/skills` | Run `codex plugin remove <plugin>@<marketplace>`. |
| `ANTIGRAVITY_MISSING_SKILLS_ENTRY` | `~/.gemini/config/skills.json` lacks `~/.agents/skills` | Enable `"antigravity"` in `config.json` and run `sksync sync`. |
| `ANTIGRAVITY_PLUGIN_DUPLICATE` | Plugin in `plugins.json` overlaps `skills.json` without `exclude` | Run `sksync sync` to update `exclude` on the `~/.agents/skills` entry. |
| `SKILL_ONLY_PLUGIN` / `NON_PORTABLE_COMMANDS` | Wrapper pseudo-plugin or Claude-only `commands/` dir | Move standalone skills to `skills/<name>/SKILL.md` and convert commands to skills. |
| `HOOK_PATH_NOT_PORTABLE` | `hooks/hooks.json` without root `hooks.json` | Add root `hooks.json` for native Antigravity discovery. |
| `MISSING_AGENT_PLUGINS_MANIFEST` | Harness-specific manifest without root Agent Plugins `v1.1.0` `plugin.json` | Add an additive root `plugin.json` (`$schema: .../1.1.0/plugin.schema.json`) while keeping overlays intact. |
| `BROKEN_HOOK_BINARY` | Deleted tool left an orphaned hook entry | Back up the reported settings file and remove the orphaned hook object. |
| `HERMES_MISSING_EXTERNAL_DIR` | Hermes `skills.external_dirs` lacks `~/.agents/skills` | Enable `"hermes"` in `config.json` and run `sksync sync`. |
| `Source "..." does not define profile "..."` | Requested `--profile` missing in catalog | Check `catalog/marketplace.json` or drop `--profile`. |
