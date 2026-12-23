# Agent Plugins v1.1.0 Normative Details

Reference loaded on demand from `SKILL.md` for failure boundaries (§4.1/§7.2.2/§7.3.2), hook stdin/stdout JSON contracts (§7.3), `PLUGIN_ROOT`/`PLUGIN_DATA` expansion (§9), and minimum client conformance (§11).

Canonical specification: `https://agent-plugins.org/specification`
Canonical schemas:
- `https://agent-plugins.org/schemas/1.1.0/plugin.schema.json`
- `https://agent-plugins.org/schemas/1.1.0/mcp.schema.json`
- `https://agent-plugins.org/schemas/1.1.0/hooks.schema.json`

## 1. Narrowest Failure Boundaries (§4.1, §7.2.2, §7.3.2, §11.3)

| Failure | Required Client Action | Scope Affected |
|---|---|---|
| `plugin.json` missing, invalid JSON, escapes plugin root, or fails schema (except unknown top-level fields) | Reject plugin; discover/execute nothing | Entire plugin |
| Unknown top-level field in `plugin.json` | Report and ignore | Non-fatal |
| Icon unreadable/unsupported/malformed | Ignore candidate; continue with remaining candidates or no icon | Icon only |
| Fixed component location escapes plugin root | Treat that component type as invalid | That component type |
| Discovered `SKILL.md` escapes plugin root | Skip that skill | That skill only |
| `mcp.json` invalid JSON, unsupported `$schema` version, or `$schema` version mismatch with `plugin.json` | Disable MCP for this plugin; keep loading other components | MCP only |
| Individual MCP entry invalid, unsupported transport, sets `PLUGIN_ROOT`/`PLUGIN_DATA` in `env`, or fails `command`/`cwd` containment | Skip that server entry; keep loading other servers/components | That server only |
| MCP server fails to start/connect/auth/handshake | Report failure; keep loading other servers/components | That server only |
| `hooks.json` invalid JSON, unsupported `$schema` version, or `$schema` version mismatch with `plugin.json` | Disable portable hooks for this plugin; keep loading other components | Hooks only |
| Unknown hook event name or empty handler array | Skip that member; keep loading other events/components | That event only |
| Individual hook handler invalid or fails `command` containment | Skip that handler; keep loading other handlers/components | That handler only |
| Hook handler fails to launch, times out, exits nonzero, or prints invalid output | Treat invocation as failed with no portable hook result | That invocation only |

## 2. Environment Variables & Placeholder Expansion (§9)

- Clients MUST inject `PLUGIN_ROOT` (resolved plugin root absolute path) and `PLUGIN_DATA` (client-managed persistent writable dir preserved across updates; MAY be deleted on uninstall) into every stdio MCP server and hook handler subprocess, replacing any same-name env vars.
- Use `PLUGIN_ROOT` for read-only bundled scripts/configs; use `PLUGIN_DATA` for installed dependencies (`node_modules`, venvs), caches, and mutable state.
- **Expansion targets (single-pass, non-recursive):**
  - stdio MCP server: every string in `args`, every string value in `env`, and `cwd`.
  - Hook handler: every string in `args`.
- **NEVER expanded:** `command`, `env` keys, or fixed component locations.
- Unrecognized `${...}` placeholders MUST remain literal; clients MUST NOT perform arbitrary shell/env interpolation.
- Do NOT put secrets or credentials in `mcp.json` `env` (visible package data).
- Putting `PLUGIN_ROOT` or `PLUGIN_DATA` as keys in MCP `env` invalidates that server entry (§7.2.2).
- Default subprocess `cwd`: plugin root for both stdio MCP (when `cwd` omitted) and every hook handler.

## 3. Hook Input / Output Schemas (§7.3, verbatim from `hooks.schema.json` v1.1.0)

Every hook handler runs as a fresh process (no ordering guarantees, no cross-handler result chaining). Stdin receives one UTF-8 JSON object (`additionalProperties: false` on all objects).

| Event | Required Input Fields | Optional Input | Valid Output (stdout JSON) |
|---|---|---|---|
| `SessionStart` | `hook_event_name: "SessionStart"`, `session_id`, `cwd` | — | `{ "additional_context": "<non-empty>" }` |
| `UserPromptSubmit` | `hook_event_name: "UserPromptSubmit"`, `session_id`, `cwd`, `prompt` | — | `{ "additional_context": "<non-empty>" }` **OR** `{ "decision": "deny", "reason": "<non-empty>" }` |
| `PreToolUse` | `hook_event_name: "PreToolUse"`, `session_id`, `cwd`, `tool_use_id`, `tool_name`, `tool_input` | `tool_profile` | `{ "decision": "allow" }` **OR** `{ "decision": "deny", "reason": "<non-empty>" }` |
| `PostToolUse` | `hook_event_name: "PostToolUse"`, `session_id`, `cwd`, `tool_use_id`, `tool_name`, `tool_input`, `tool_result` | `tool_profile` | `{ "additional_context": "<non-empty>" }` |
| `Stop` | `hook_event_name: "Stop"`, `session_id`, `cwd`, `continuation_active` (bool) | — | `{ "decision": "continue", "reason": "<non-empty>" }` |

**Portable `tool_profile` values (`PreToolUse` / `PostToolUse`):**
- `mcp`: `input: { name, arguments }`; PostToolUse adds `result`.
- `shell`: `input: { command }`; PostToolUse adds `result: { output, exit_code }`.
- `file.read`: `input: { path }`; PostToolUse adds `result: { content }`.
- `file.modify`: `input: { operations: [{ kind: "edit"|"write"|"delete", path } | { kind: "move", from, to }] }`.
- `web.fetch`: `input: { url }`.
- `web.search`: `input: { queries }`.

Note: `cwd` inside hook stdin JSON is the **agent's** working directory, NOT `PLUGIN_ROOT`.

## 4. Minimum Client Conformance Checklist (§11.1)

1. Load a plugin from a directory path and validate `plugin.json` via `$schema` (with non-fatal unknown top-level fields exception).
2. Ignore unimplemented `extensions` namespaces without validating their contents.
3. Discover supported components at fixed locations (`skills/`, `mcp.json`, `hooks.json`, `assets/`).
4. If supporting MCP: validate `mcp.json` `$schema`, support `stdio` and/or `streamable-http`.
5. If supporting hooks: validate `hooks.json` `$schema`, implement all 5 events (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`).
6. Inject `PLUGIN_ROOT` and `PLUGIN_DATA`, expand placeholders in supported fields only, resolve `command` as a single executable token, and default subprocess `cwd` to plugin root.
7. Support at least one component type (skills-only clients can conform).
