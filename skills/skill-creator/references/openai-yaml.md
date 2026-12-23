# `agents/openai.yaml` Reference

`agents/openai.yaml` is optional, harness-facing metadata read by Codex (and ignored by harnesses that do not use it). Keep values consistent with `SKILL.md`, and include optional UI fields only when provided or requested.

## Full Schema

```yaml
interface:
  display_name: "Optional user-facing name"
  short_description: "Optional user-facing blurb (25-64 chars)"
  icon_small: "./assets/small-400px.png"
  icon_large: "./assets/large-logo.svg"
  brand_color: "#3B82F6"
  default_prompt: "Use $skill-name to perform a concrete starter task."

dependencies:
  tools:
    - type: "mcp"
      value: "github"
      description: "GitHub MCP server"
      transport: "streamable_http"
      url: "https://api.githubcopilot.com/mcp/"

policy:
  allow_implicit_invocation: true
```

## Field Rules

- Quote all string values; keep YAML keys unquoted.
- `interface.display_name`: Human-facing title shown in skill lists and UI chips.
- `interface.short_description`: Concise UI summary, strictly **25–64 characters**.
- `interface.icon_small` / `interface.icon_large`: Relative paths to icons stored under `./assets/`.
- `interface.brand_color`: Hex accent color (e.g., `"#3B82F6"`).
- `interface.default_prompt`: Short (typically 1 sentence) example prompt that **must explicitly mention `$skill-name`**.
- `dependencies.tools[]`: Tool dependencies (`type: "mcp"` with `value`, `description`, `transport`, `url`).
- `policy.allow_implicit_invocation`: Defaults to `true`. Set `false` **only** when the user explicitly requests an explicit-only (`$skill-name`) skill.

## Invocation Policy Guardrail

- **Do not infer `allow_implicit_invocation: false` from sensitive operations or required approvals.** Keep the skill automatically discoverable and require explicit user authorization immediately before any mutating or external action.
- **Preserve existing `policy` and `dependencies`:** When updating an existing `agents/openai.yaml` that already defines `policy` or `dependencies`, edit only the intended fields in place rather than regenerating the file from scratch.

## Generating Metadata

For new skills or interface-only files:

```bash
python3 "$SC_DIR/scripts/generate_openai_yaml.py" <path/to/skill> --interface short_description="Concise 25-64 char UI summary"
```
