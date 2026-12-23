---
name: agent-plugins
description: Use when authoring, validating, migrating, or packaging portable Agent Plugins v1.1.0 (plugin.json, mcp.json, hooks.json, assets/, extensions/) or dual-purpose marketplaces for Claude Code, Codex, Antigravity, sksync, and npx skills. Do not trigger for ordinary app code or standalone single-skill prose edits.
---

# Agent Plugins (v1.1.0)

Author vendor-neutral plugins conforming to the official **Agent Plugins Specification v1.1.0** (`https://agent-plugins.org/specification`). Keep every package self-contained, strict on containment, explicit on schema versions, and isolated on failures.

For exact hook stdin/stdout JSON contracts, `tool_profile` shapes, failure boundaries, placeholder expansion rules, and client conformance requirements, read [references/spec-details.md](references/spec-details.md).

## Standard Package Layout

```text
my-plugin/
├── plugin.json                # Required manifest (exact $schema version)
├── assets/
│   └── icon.png               # Optional portable icon (regular file, lowercase basename)
├── skills/
│   └── <skill-name>/
│       ├── SKILL.md           # Agent Skills spec (frontmatter name matches dir)
│       ├── scripts/           # Optional executables
│       └── references/        # Optional on-demand deep docs
├── mcp.json                   # Optional MCP server config (same $schema version)
├── hooks.json                 # Optional portable lifecycle hooks (same $schema version)
├── hooks/                     # Optional hook scripts referenced as ./hooks/...
├── <reverse.domain.ns>/       # Optional client-specific extension directory
├── LICENSE
└── CHANGELOG.md
```

## Path Containment & Icon Rules (§4)

- Every package-supplied file, directory, and symlink MUST resolve within the filesystem-resolved plugin root.
- Config fields defined as plugin-relative paths (`command`, `cwd`) MUST start with `./` (never `../` or bare paths). Command `args` and `env` values are opaque strings.
- Do not place custom files in `assets/`; client-specific files belong in a top-level reverse-domain extension directory (e.g. `com.example.client/`).
- **Icons (§4.3.1):** Regular file directly in `assets/` with lowercase basename `icon.<ext>` (never `assets/icons/icon.png`, `Icon.png`, or `icon.PNG`). Provide `assets/icon.png` (512×512 PNG recommended, legible at 16×16) because only PNG is guaranteed across clients that render icons. SVG is optional (clients must block active content/external resources). Icon failures never invalidate a plugin.

## Canonical Manifest (`plugin.json`, §5 & §10)

Schema: `https://agent-plugins.org/schemas/1.1.0/plugin.schema.json`

Required: `$schema`, `name` (1–64 chars, `[a-z0-9.-]`, no leading/trailing `.` or `-`, no `--` or `..`).

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "my-plugin",
  "version": "1.0.0",
  "displayName": "My Plugin",
  "description": "Concise description of what this plugin provides.",
  "author": { "name": "Owner", "email": "owner@example.com", "url": "https://example.com" },
  "homepage": "https://github.com/org/repo",
  "repository": "https://github.com/org/repo",
  "license": "MIT",
  "keywords": ["workflow"],
  "extensions": {}
}
```

- Optional fields: `version` (SemVer recommended), `displayName`, `description`, `author`, `homepage`, `repository`, `license`, `privacyPolicyUrl`, `termsOfServiceUrl`, `keywords`, `extensions` (reverse-domain keys).
- Unknown top-level fields in `plugin.json` are **non-fatal** (clients report and ignore them). Any other `plugin.json` schema violation is **fatal** and rejects the entire plugin.
- **Version lockstep (§10.1):** When `mcp.json` or `hooks.json` is present, its `$schema` version MUST match `plugin.json`'s `$schema` version.

## MCP Servers (`mcp.json`, §7.2)

Schema: `https://agent-plugins.org/schemas/1.1.0/mcp.schema.json`

- `stdio`: requires `type: "stdio"`, `command`; optional `args`, `env` (**MUST NOT** set `PLUGIN_ROOT` or `PLUGIN_DATA`, and **MUST NOT** embed secrets), `cwd` (`./...`, `${PLUGIN_ROOT}`, or `${PLUGIN_DATA}`), `extensions`. Default `cwd` is the plugin root.
- `streamable-http`: requires `type: "streamable-http"`, `url`; optional `headers`, `extensions`.
- `sse` (legacy): requires `type: "sse"`, `url`; optional `headers`, `extensions`.

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": {
    "helper": {
      "type": "stdio",
      "command": "node",
      "args": ["${PLUGIN_ROOT}/dist/server.js"],
      "cwd": "${PLUGIN_DATA}",
      "env": { "CACHE_DIR": "${PLUGIN_DATA}/cache" }
    }
  }
}
```

## Hooks (`hooks.json`, §7.3)

Schema: `https://agent-plugins.org/schemas/1.1.0/hooks.schema.json`

Exact top-level keys: `$schema` and `hooks` only (`additionalProperties: false`).
Supported events: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`.
Each event maps to a non-empty array of `{ command, args?, extensions? }`.

- Handlers run as fresh processes with `cwd = PLUGIN_ROOT` (note: event input `cwd` is the **agent's** working directory, not the plugin root).
- Clients pass one UTF-8 JSON object on stdin and validate stdout against the event's output schema. Read [references/spec-details.md](references/spec-details.md) before writing or validating hook scripts.
- Placeholder expansion (`${PLUGIN_ROOT}`, `${PLUGIN_DATA}`) is **single-pass, non-recursive**, applies to hook `args` (and MCP `args`, `env` values, `cwd`), and **never** applies to `command` or `env` keys.

## Dual-Purpose Marketplace Layout (Claude Code + Codex + Antigravity + sksync + npx skills)

- Store canonical definitions in `catalog/marketplace.json` with optional `profiles`.
- Put multi-component packs (skills + hooks/MCP/agents/commands) under `plugins/<name>/`.
- Put single skills without extra components directly under `skills/<name>/SKILL.md` (avoid wrapper pseudo-plugins).
- Generate `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json` from `catalog/marketplace.json`.
- **Omit `metadata.pluginRoot: "."`** from `.claude-plugin/marketplace.json` so `npx skills add <repo> --list` discovers plugin skills without `--full-depth`.
- Never give a command and a skill the same name inside one plugin pack.
- Note: `.agents/skills/` inside a repo is treated by `sksync` and `npx skills` as a fallback only when no manifest, `skills/`, root `SKILL.md`, or top-level `<skill>/SKILL.md` exist. Put published skills under `skills/<name>/`.

## Validation Checklist

1. Confirm standalone `skills/<name>/` vs plugin `plugins/<name>/` (no skill-only plugin wrappers).
2. Confirm `plugin.json`, `mcp.json`, and `hooks.json` share the exact same `$schema` version (`1.1.0`).
3. Verify every package path resolves inside the plugin root; relative `command`/`cwd` values start with `./`.
4. Verify no `PLUGIN_ROOT`/`PLUGIN_DATA` overrides or secrets appear in `mcp.json` `env`, and no placeholders appear in `command` or `env` keys.
5. Verify icon candidates sit directly in `assets/` with lowercase `icon.<ext>` (prefer `assets/icon.png`).
6. Run validators: `sksync validate . --strict`, `claude plugin validate .` (if Claude index present), and `npx skills add . --list`.
