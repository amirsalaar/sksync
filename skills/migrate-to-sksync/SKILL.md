---
name: migrate-to-sksync
description: >-
  Use when migrating existing skills, plugins, or npx-skills lockfiles from Claude Code, Codex,
  Cursor, Pi, Hermes, OpenCode, or Antigravity into sksync. Do not use for routine sksync
  add/sync/update or fresh setups with no existing skills.
license: MIT
---

# migrate-to-sksync

Migrate an existing multi-harness skills/plugins setup into `sksync` as a **gated 3-stop workflow**. Do **not** delete, overwrite, or mutate any file until the user approves the plan and a backup exists.

## Non-Negotiable Safety Rules

- **Never read raw harness configs into context** (`~/.claude/settings.json`, `~/.codex/config.toml`, `~/.hermes/config.yaml`, or any `.env`). They routinely hold API keys, tokens, and headers. Extract only keys, plugin IDs, hook binaries, and TOML section headers.
- **Close other active agent sessions before Gate 3 Apply:** Claude Code and Codex overwrite `settings.json` / plugin state on exit.
- **Ignore non-skill entries** (`.DS_Store`, `README.md`, `_shared/`, `__pycache__/`) without deleting them.
- **Respect harness env overrides:** `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR`, `HERMES_HOME`, `XDG_CONFIG_HOME`, `SKSYNC_CONFIG_DIR`.
- **Delegate CLI flag details to `sksync --help`** or the `sksync` skill rather than duplicating them here.

---

## Gate 1 — Read-Only Inventory & Collision Check

**STOP: zero writes in this phase.**

1. **Check `sksync` and any existing config:**
   - Run `command -v sksync && sksync --version`. If missing, install via `npm install -g sksync-cli` or `bun add -g github:amirsalaar/sksync`.
   - Check if `${SKSYNC_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sksync}/config.json` (or repo `.sksync.json`) already exists so you resume rather than overwrite it.
   - Check whether `config.json` or `~/.agents/skills/` is itself a symlink (e.g., dotfiles repo or `/nix/store`).
2. **Inspect harness root directories first (use `ls -ld`, not just children):**
   - Check each root for whole-directory symlinks (e.g., `~/.codex/skills -> ~/.agents/skills`), which can cause loops if treated as separate roots:
     - `${HOME}/.agents/skills` (canonical target)
     - `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills`
     - `${CODEX_HOME:-$HOME/.codex}/skills`
     - `${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/skills`
     - `${HERMES_HOME:-$HOME/.hermes}/skills`
     - `${HOME}/.cursor/skills`
     - `${XDG_CONFIG_HOME:-$HOME/.config}/opencode/skills`
     - `${HOME}/.gemini/config/skills`
3. **Read plugin & lockfile metadata safely (names/paths only, never secret values):**
   - `npx skills` lockfiles: `~/.agents/.skill-lock.json` or repo `skills-lock.json` (map entries to remote Git repos).
   - Claude: `jq '.plugins | keys' installed_plugins.json` and `jq '.enabledPlugins' settings.json`.
   - Codex: `grep -E '^\[+(marketplaces|plugins|skills\.config)' "$CODEX_HOME/config.toml"`.
   - Antigravity: `~/.gemini/config/{plugins,skills}.json` (never touch `~/.gemini/antigravity/builtin/`).
   - Hermes: `grep -A5 'external_dirs' "$HERMES_HOME/config.yaml"` (never touch bundled `~/.hermes/skills` defaults).
4. **If migrating inside a Git repo (`-p`), check `git ls-files`:**
   - If `.agents/skills/` or `.claude/skills/` files are already tracked in Git and teammates do **not** use `sksync`, **stop and warn** before replacing them with `.gitignore`'d symlinks.
5. **Diff same-named skills before calling them duplicates:**
   - For every skill name appearing in 2+ places (or matching a candidate upstream repo), run `diff -rq <dirA> <dirB>`. Classify each item strictly into one bucket:

| Bucket | Meaning | Default Action |
| --- | --- | --- |
| **Remote-tracked** | Known Git repo / `npx skills` lockfile entry | Map to `sksync add <repo>` (use `--sparse` for large monorepos) |
| **Duplicate (identical)** | Byte-identical copy (`diff -rq` clean) or skill-only plugin shadowing `~/.agents/skills` | Consolidate to one canonical link; remove extra copy after approval |
| **Divergent / Collision** | Same folder name, **different** content (or local edits over upstream) | **STOP — show diff summary**, let user choose keep-local / upstream / rename |
| **Local custom** | No remote source, unique content | Keep untouched as unmanaged in `~/.agents/skills` (or offer to publish later) |
| **External-managed** | Symlink to live dev checkout (`~/dev/...`), dotfiles repo, Stow, Chezmoi, or `/nix/store` | **Do not move/overwrite**; leave linked or ask before transferring ownership |
| **Bundled default** | Hermes defaults, `~/.gemini/antigravity/builtin/`, Codex bundled plugins | **Never touch** |
| **Project-specific** | Scoped to one repo/org but sitting globally | Recommend `-p` isolated project scope instead of global |
| **Stale / Broken** | Dead symlink, unreferenced plugin cache, or orphan hook binary | List for optional cleanup after approval |

---

## Gate 2 — Present Plan, Get Approval & Back Up

**STOP: wait for explicit user approval before modifying anything.**

1. Present a compact migration table:
   `Skill / Plugin | Current Path(s) | Bucket | Proposed Action | Scope (-g/-p)`
2. Remind the user to close other running Claude Code / Codex sessions.
3. Ask explicit approval for every deletion, plugin removal, hook edit, or replacement of divergent copies.
4. Once approved, create a private backup **outside any Git repo** before any mutation:

   ```bash
   BK="$HOME/.sksync-migration-backups/$(date +%Y%m%d-%H%M%S)"
   mkdir -p -m 700 "$BK"
   # Copy ONLY files/dirs that will actually be modified, preserving symlinks (-a).
   # Never copy untouched .env files and never print backed-up config contents.
   cp -a "<path-to-modify>" "$BK/"
   ls -la "$BK"
   ```

   If `~/.agents/` is symlinked or Git-tracked, keep backups in `~/.sksync-migration-backups/`, never inside `~/.agents/`.

---

## Gate 3 — Dry-Run, Apply, Verify & Rollback

1. **Bootstrap (only if no existing `sksync` config):**
   - Run `sksync init --harnesses <detected>` (include `-p` or `-g` explicitly in non-interactive shells).
   - For private repos, confirm `gh auth setup-git` or use SSH URLs.
2. **Add mapped sources with `--dry-run` first:**
   - Preview each `sksync add [-p|-g] <repo> --dry-run`.
   - Use `--sparse <subdir> --skill <name>` for huge monorepos.
   - For multi-harness marketplaces, pass `--claude-plugins` and `--antigravity-plugins` (do **not** pass `--codex-plugins` for skill-only packs; Codex reads `~/.agents/skills` natively and lacks a `skills.json` `exclude` filter).
   - Check `sksync sync --dry-run` before running `sksync sync` so backups, prunes, and conflicts are reviewed first.
3. **Per-harness cleanup (only approved items):**
   - Claude Code: duplicate symlinks in `~/.claude/skills` prune automatically on `sksync sync`.
   - Codex: remove approved skill-only duplicate plugins (`codex plugin remove <plugin>@<mp>`).
   - Antigravity: verify `~/.gemini/config/plugins.json` and the `exclude` array in `skills.json`.
   - Hermes: confirm `skills.external_dirs` includes `~/.agents/skills`; leave `~/.hermes/skills` defaults intact.
4. **Verify:**
   - Run `sksync doctor` and resolve remaining errors (and inspect any `PROMPT_BUDGET_HIGH`, duplicate, broken-hook, or portability warnings).
   - Run `sksync list` to confirm expected sources and pinned SHAs.
   - Optionally audit newly discovered or unmanaged skills with `skill-audit`.
5. **Print exact 2-step rollback instructions:**
   1. Remove `sksync`-managed links/sources first (`sksync remove [-p|-g] <alias>` or remove only newly added symlinks) so stale links do not linger.
   2. Restore modified files/dirs from `$BK/` using `cp -a`.

Keep `$BK/` until the user confirms all harnesses work across fresh sessions.
