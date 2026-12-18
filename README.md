# sksync

An opinionated, symlink-first CLI for syncing remote Agent Skills and plugins across AI coding harnesses (`codex`, `claude-code`, `pi`, `hermes`, `cursor`, `opencode`) without copying files or double-loading skills.

## Why sksync

Teams running multiple coding agents hit the same four problems:

1. **Copy drift across harnesses:** Installing skills separately in Claude Code, Codex, Pi, and Hermes creates duplicated folders, stale caches, and divergent versions.
2. **Plugin vs. skill collisions:** Claude plugins deliver hooks, subagents, slash commands, LSPs, and MCPs alongside skills. Symlinking the same skill into `~/.claude/skills` double-loads it. Enabling skill-only Codex plugins duplicates `~/.agents/skills`.
3. **No machine profiles or repo layers:** Every laptop loads every skill globally, blowing context budgets.
4. **No cross-harness health check:** Broken hooks, orphaned symlinks, duplicate skill names, and stale caches go unnoticed.

`sksync` applies the core pattern behind Uber's `aifx` strictly to skills and plugins:

```text
Remote Git repos (Agent Plugins 1.0, Claude/Codex marketplaces, or plain skills/)
        |
        v  shallow git clone/fetch once -> pinned SHA in sksync.lock.json
~/.local/share/sksync/repos/<host>/<owner>/<repo>
        |
        v  symlinks only, zero file copies
Canonical skill root: ~/.agents/skills/<skill>
        |
        +--> Codex       reads ~/.agents/skills natively
        +--> Pi          reads ~/.agents/skills natively
        +--> Hermes      sets skills.external_dirs -> ~/.agents/skills (defaults untouched)
        +--> Claude Code installs declared plugins for hooks/agents/MCP; symlinks ONLY
        |                skills not already delivered by an enabled Claude plugin
        +--> Cursor / OpenCode  symlinks from ~/.agents/skills
```

## Quickstart

Requires [Bun](https://bun.sh) >= 1.1.0 and `git`.

```bash
# Install globally from checkout
bun link

# 1. Initialize ~/.config/sksync/config.json (auto-detects installed harnesses)
sksync init

# 2. Add remote marketplaces or skill repos
sksync add org/team-ai-toolkit --profile dev --claude-plugins
sksync add you/personal-configs --profile core
sksync add openclaw/gogcli

# 3. Audit all harnesses for duplicates, broken symlinks/hooks, stale caches, budget
sksync doctor
```

## Commands

| Command | Description |
| --- | --- |
| `sksync init [--harnesses ...]` | Create `~/.config/sksync/config.json` |
| `sksync add <repo> [options]` | Add a GitHub repo (`owner/repo`), git URL, or local path and sync |
| `sksync remove <alias\|repo>` | Remove a source and prune its managed symlinks |
| `sksync sync [--dry-run] [--profile p1,p2] [--frozen-lockfile]` | Reconcile all sources, symlinks, and harness adapters |
| `sksync update [alias]` | Pull latest commits for remote sources, update lockfile, and re-sync |
| `sksync list [--json]` | Display sources, pinned SHAs, and managed symlinks |
| `sksync doctor [--json]` | Audit broken symlinks, duplicates, broken hooks, stale caches, and prompt budget |

## Configuration

Global config lives at `~/.config/sksync/config.json`. Any repository can add a `.sksync.json` overlay to layer repo-specific sources or profiles additively.

```json
{
  "version": 1,
  "harnesses": ["codex", "claude-code", "pi", "hermes"],
  "profiles": ["core", "work"],
  "sources": [
    {
      "alias": "personal",
      "repo": "amirsalaar/personal_configs",
      "profiles": ["core"],
      "claudePlugins": ["ac-core", "ac-agents", "ac-sdlc"]
    },
    {
      "alias": "propilot",
      "repo": "propilot-org/ai-toolkit",
      "profiles": ["dev", "biz"],
      "whenProfiles": ["work"],
      "claudePlugins": ["propilot-dev-plugin", "propilot-business-plugin"]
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

### Conflict precedence

Sources are evaluated in order. If two sources ship a skill with the same name (for example `prd`), the earlier source wins deterministically and `sksync` prints the conflict notice.

## Dual-Purpose Marketplace Compatibility

Any repository works with zero custom lock-in. `sksync` natively discovers:

- **Agent Plugins 1.0:** `catalog/marketplace.json` + `plugins/<name>/plugin.json` + `skills/<name>/SKILL.md`
- **Claude Code marketplaces:** `.claude-plugin/marketplace.json`
- **Codex marketplaces:** `.agents/plugins/marketplace.json`
- **Plain skill repos:** `skills/<name>/SKILL.md`, `.agents/skills/<name>/SKILL.md`, top-level `<name>/SKILL.md`, or single-skill root `SKILL.md`

Marketplaces can optionally declare named profiles inside `catalog/marketplace.json` (or `catalog/profiles.json`):

```json
{
  "profiles": {
    "dev": {
      "description": "Engineering workflows and agents",
      "plugins": ["propilot-dev-plugin", "llm-wiki"],
      "claudePlugins": ["propilot-dev-plugin", "llm-wiki"]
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
