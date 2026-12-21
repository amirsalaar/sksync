# Authoring sksync-Compatible Repositories

`sksync` discovers skills from any standard repository without requiring custom lock-in.

## Supported Repository Layouts

1. **Agent Plugins v1.1.0 (v1.0 compatible) dual-purpose marketplace (recommended for teams):**
   ```text
   repo/
   ├── catalog/marketplace.json          # Canonical catalog + optional "profiles"
   ├── .claude-plugin/marketplace.json   # Generated Claude Code index (omit metadata.pluginRoot: ".")
   ├── .agents/plugins/marketplace.json  # Generated Codex index
   ├── plugins/<plugin>/
   │   ├── plugin.json                   # Portable Agent Plugins v1.1.0 manifest
   │   ├── .claude-plugin/plugin.json    # Generated Claude overlay
   │   ├── skills/<skill>/SKILL.md       # Bundled skills
   │   ├── agents/ commands/ hooks/      # Optional Claude-native extensions
   └── skills/<standalone>/SKILL.md      # Optional standalone skills
   ```
2. **Claude Code or Codex marketplace:** `.claude-plugin/marketplace.json` or `.agents/plugins/marketplace.json`.
3. **Plain skills repository:** `skills/<name>/SKILL.md`, `.agents/skills/<name>/SKILL.md`, top-level `<name>/SKILL.md`, or a single-skill root `SKILL.md`.

## Optional Marketplace Profiles

Declare optional named bundles inside `catalog/marketplace.json` (or `catalog/profiles.json`):

```json
{
  "profiles": {
    "dev": {
      "description": "Engineering workflows and agents",
      "plugins": ["acme-dev-plugin", "llm-wiki"],
      "skills": ["skill-cleaner"],
      "exclude": ["deprecated-skill"],
      "claudePlugins": ["acme-dev-plugin", "llm-wiki"],
      "antigravityPlugins": ["acme-dev-plugin"],
      "codexPlugins": []
    }
  }
}
```

- `plugins`: plugin bundles whose skills are symlinked into `~/.agents/skills`.
- `skills`: standalone skills (or skill globs) to include.
- `exclude`: skill names or globs to suppress.
- `claudePlugins`: plugins to install natively via `claude plugin` for hooks, subagents, commands, or MCPs.
- `antigravityPlugins` / `codexPlugins`: optional non-skill native plugins for Antigravity (`plugins.json` + auto-`exclude` in `skills.json`) or Codex (skips skill-only packs).

## Portability & Compatibility Checklist

- Omit `"pluginRoot": "."` from `.claude-plugin/marketplace.json` metadata so `npx skills add owner/repo --list` discovers all plugin skills without `--full-depth`.
- Do not wrap standalone skills inside `plugins/<name>/` with zero non-skill components — put them under `skills/<name>/SKILL.md` (`SKILL_ONLY_PLUGIN`).
- Do not use `commands/` in portable plugins — convert commands to `skills/<name>/SKILL.md` (`NON_PORTABLE_COMMANDS`), and place `hooks.json` at plugin root for native Antigravity discovery (`HOOK_PATH_NOT_PORTABLE`).
- Antigravity reads `mcp_config.json` (not `.mcp.json`); Pi Packages use `package.json` `"pi": { "skills": ["./skills"], "extensions": ["./extensions"] }`.
- Keep each skill exactly one level deep (`skills/<name>/SKILL.md`) with frontmatter `name` matching the directory name.
- Keep `description` trigger-only (`"Use when..."`, <= 400 chars, no workflow summary) and `SKILL.md` under 500 lines / 20 KB; move long tables and runbooks into `references/`.
- Validate before publishing with `sksync validate . --strict`, `sksync add . --dry-run` (in an isolated `HOME`), and `npx skills add . --list`.
