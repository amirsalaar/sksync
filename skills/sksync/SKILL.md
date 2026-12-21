---
name: sksync
description: >-
  Install, configure, sync, and audit remote Agent Skills and plugins across Claude Code,
  Codex, Pi, Hermes, Cursor, and OpenCode using the sksync CLI. Use whenever the user asks
  to install sksync, set up skills or plugins on a machine, sync a skills marketplace,
  deduplicate skills across harnesses, pin skill versions, manage machine tags or marketplace
  profiles, or fix broken skill symlinks and hooks.
license: MIT
---

# sksync

Use `sksync` to keep one canonical `~/.agents/skills` symlink root fed by remote Git repositories, projected cleanly into every coding harness without copying skill files or double-loading plugin-owned skills.

## Core Mental Model

- **Repo store (`~/.local/share/sksync/repos/`):** Each remote Git source (`owner/repo`, SSH/HTTPS URL, or local path) is shallow-cloned once and pinned by commit SHA in `~/.config/sksync/sksync.lock.json`.
- **Canonical root (`~/.agents/skills/`):** Managed skills are symlinks into the repo store. Earlier sources in `config.json` win deterministically on name conflicts. Colliding non-symlink folders are backed up before replacing; unmanaged third-party skills stay untouched.
- **Harness projections:**
  - `codex` and `pi`: read `~/.agents/skills` natively.
  - `hermes`: adds `~/.agents/skills` to `skills.external_dirs`; bundled `~/.hermes/skills` defaults stay untouched.
  - `antigravity`: registers `~/.agents/skills` in `~/.gemini/config/skills.json` globally (preserving existing `inherits`/`entries`); reads `.agents/skills/` natively in projects. With `--antigravity-plugins` (or `nativePlugins.antigravity`), registers non-skill plugins in `plugins.json` and auto-excludes their skill names in `skills.json` so zero skills duplicate.
  - `claude-code`: installs opted-in Claude plugins (for hooks, subagents, commands, MCPs) and symlinks only skills not already delivered by an enabled Claude plugin into `~/.claude/skills`.
  - `cursor` and `opencode`: symlink from `~/.agents/skills` into each harness's skill directory.
- **`tags` vs. `profiles`:**
  - `tags` / `whenTags` (`--tag`, `--when-tag`): machine-level activation gates that turn entire sources on or off per machine or repo `.sksync.json` overlay. Sources without `whenTags` are always active.
  - `profiles` (`--profile` on `add`): optional named bundles declared inside a marketplace repository's `catalog/marketplace.json` or `catalog/profiles.json`. Omit `--profile` to install all skills discovered in a repo.

## 1. Check or Install `sksync`

Verify `sksync` is on `PATH` before running commands:

```bash
command -v sksync && sksync --version
```

If missing, check for Bun and install globally from GitHub:

```bash
# Install Bun first if missing
command -v bun >/dev/null 2>&1 || curl -fsSL https://bun.sh/install | bash

# Install sksync globally on PATH (~/.bun/bin/sksync)
bun add -g github:amirsalaar/sksync

# Verify installation
sksync --version
```

Fallback if developing locally from a Git clone:

```bash
git clone https://github.com/amirsalaar/sksync.git && cd sksync && bun link
```

## 2. Bootstrap a New Machine

1. Initialize `~/.config/sksync/config.json` (auto-detects installed harnesses, or pass `--harnesses` explicitly):

   ```bash
   sksync init --harnesses codex,claude-code,pi,hermes
   ```

2. Add remote skill repos or dual-purpose marketplaces. Preview first with `--dry-run` on machines that already have skills installed:

   ```bash
   # Plain skills repo (all skills)
   sksync add openclaw/gogcli --dry-run
   sksync add openclaw/gogcli

   # Dual-purpose marketplace with named profiles and machine tag gate
   sksync add acme-org/ai-toolkit --alias team --profile dev,biz --when-tag work --claude-plugins

   # Pin a specific branch, tag, or commit SHA
   sksync add acme-org/ai-toolkit --ref main --profile dev
   ```

3. Sync with active machine tags (or persist `"tags": ["work"]` in `~/.config/sksync/config.json`):

   ```bash
   sksync sync --dry-run --tag work
   sksync sync --tag work
   ```

4. Audit every harness after syncing (and optionally audit newly added third-party skills with the bundled `skill-audit` skill — pass `--skill sksync` when installing `amirsalaar/sksync` to omit it):

   ```bash
   sksync doctor
   ```

## 3. Day-to-Day Operations

| Goal | Command |
| --- | --- |
| Pull latest commits and re-sync | `sksync update` (or `sksync update <alias>`) |
| Reproduce exact pinned SHAs from lockfile | `sksync sync --frozen-lockfile` |
| Sync without network access | `sksync sync --offline` |
| Inspect sources, SHAs, and managed symlinks | `sksync list` (add `--json` for scripts) |
| Remove a source and prune its managed links | `sksync remove [-p\|-g] <alias>` |
| Install/sync strictly for the current Git repo | `sksync add -p <repo>` (writes `.sksync.json`, `.sksync.lock.json`, `# sksync-managed` `.gitignore` block, and immutable per-SHA worktrees) |
| Install/sync globally from inside a Git repo | `sksync add -g <repo>` |
| Sparse-checkout one skill from a huge monorepo | `sksync add <repo> --sparse skills/<name> --skill <name>` |

Always prefer `--dry-run` before running `sync` or `remove` on a machine with pre-existing manual skills so the user can see which directories would be backed up or pruned.

## 4. Authoring Compatible Marketplaces

When structuring a new or existing repository to work cleanly with `sksync`, Claude Code, Codex, and `npx skills`, read [references/marketplace-authoring.md](references/marketplace-authoring.md).

## 5. Error Recovery

| Failure / Symptom | Cause | Fix |
| --- | --- | --- |
| `sksync: command not found` after `bun add -g` | `~/.bun/bin` is not on `PATH` | Export `PATH="$HOME/.bun/bin:$PATH"` in shell startup (`~/.zshenv` or `~/.bashrc`) and verify `which sksync`. |
| `git clone` fails on private `owner/repo` | Git HTTPS credentials not configured | Run `gh auth setup-git`, or pass SSH form `git@github.com:owner/repo.git` to `sksync add`. |
| `doctor` reports `CODEX_PLUGIN_DUPLICATE` | A skill-only Codex plugin duplicates `~/.agents/skills` | Run `codex plugin remove <plugin>@<marketplace>` (Codex reads `~/.agents/skills` natively). |
| `doctor` reports `CLAUDE_PLUGIN_DUPLICATE` | Legacy symlink in `~/.claude/skills` shadows enabled Claude plugin | Run `sksync sync`; Claude adapter automatically unlinks duplicates pointing at `~/.agents/skills`. |
| `doctor` reports `BROKEN_HOOK_BINARY` | Deleted tool left an orphaned hook entry | Inspect the reported file (`~/.claude/settings.json` or `~/.codex/hooks.json`), back it up, and remove only the orphaned hook object. |
| `doctor` reports `HERMES_MISSING_EXTERNAL_DIR` | Hermes `skills.external_dirs` lacks `~/.agents/skills` | Ensure `"hermes"` is in `harnesses` and run `sksync sync` (or add `~/.agents/skills` manually if custom dirs already exist). |
| `Source "..." does not define profile "..."` | Requested `--profile` name missing in repo catalog | Inspect the repo's `catalog/marketplace.json` or drop `--profile` to include all discovered skills. |
