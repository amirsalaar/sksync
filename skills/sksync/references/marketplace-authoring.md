# Authoring sksync-Compatible Repositories

`sksync` discovers skills from any standard repository without requiring custom lock-in.

## Supported Repository Layouts

1. **Agent Plugins 1.0 dual-purpose marketplace (recommended for teams):**
   ```text
   repo/
   ├── catalog/marketplace.json          # Canonical catalog + optional "profiles"
   ├── .claude-plugin/marketplace.json   # Generated Claude Code index (omit metadata.pluginRoot: ".")
   ├── .agents/plugins/marketplace.json  # Generated Codex index
   ├── plugins/<plugin>/
   │   ├── plugin.json                   # Portable Agent Plugins 1.0 manifest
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
      "claudePlugins": ["acme-dev-plugin", "llm-wiki"]
    }
  }
}
```

- `plugins`: plugin bundles whose skills are symlinked into `~/.agents/skills`.
- `skills`: standalone skills (or skill globs) to include.
- `exclude`: skill names or globs to suppress.
- `claudePlugins`: plugins to install natively via `claude plugin` for hooks, subagents, commands, or MCPs.

## Compatibility Checklist

- Omit `"pluginRoot": "."` from `.claude-plugin/marketplace.json` metadata so `npx skills add owner/repo --list` discovers all plugin skills without `--full-depth`.
- Keep each skill exactly one level deep (`skills/<name>/SKILL.md`) with frontmatter `name` matching the directory name.
- Keep `description` concise (<= 400 chars / ~100 tokens) and `SKILL.md` under 500 lines; move long tables and runbooks into `references/`.
- Validate discovery before publishing with `sksync add . --dry-run` (in an isolated `HOME`) and `npx skills add . --list`.
