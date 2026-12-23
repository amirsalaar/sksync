---
name: skill-cleaner
description: "Skill audit across Claude Code, Codex, and other agents: budget, usage, duplicates, compact descriptions."
---

# Skill Cleaner

Use when trimming skill prompt budget, finding duplicate skills, auditing enabled/disabled skill roots, or deciding which skills/plugins to remove. Works with Claude Code, Codex, and any agent that loads skills from `~/.agents/skills/`.

## Workflow

1. Resolve the script path first. This skill gets installed into different roots
   depending on which agent picked it up, so hardcoding one path breaks whenever
   the install topology differs from the author's machine:

```bash
ROOT="${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-}}"
if [ -n "$ROOT" ] && [ -f "$ROOT/skills/skill-cleaner/scripts/skill-cleaner.ts" ]; then
  SC="$ROOT/skills/skill-cleaner/scripts/skill-cleaner.ts"
else
  SC="$(ls -d ~/.agents/skills/skill-cleaner ~/.claude/skills/skill-cleaner \
    ~/.codex/skills/skill-cleaner 2>/dev/null | head -1)/scripts/skill-cleaner.ts"
fi
```

Do not hardcode a plugin cache path: marketplace installs sit under a versioned
directory that changes on every release.

2. Run the analyzer from any working directory:

```bash
node --experimental-strip-types "$SC" --months 3
```

Useful variants:

```bash
# Skip log scanning (faster)
node --experimental-strip-types "$SC" --no-logs

# Filesystem scan only, skip live Codex inventory
node --experimental-strip-types "$SC" --no-live --no-logs

# Wider log window
node --experimental-strip-types "$SC" --months 6 --max-log-mb 800 --deep-logs

# Override context window and budget percent
node --experimental-strip-types "$SC" --context-tokens 200000 --budget-percent 2 --no-logs

# Scan only specific roots
node --experimental-strip-types "$SC" --root ~/.agents/skills --root-only --no-logs

# JSON output for scripting
node --experimental-strip-types "$SC" --json --no-logs
```

If the analyzer prints nothing and exits 0, the `scripts/package.json` declaring
`{"type": "module"}` is missing. Without it Node loads the `.ts` as CommonJS, the
`import.meta.url` entrypoint guard never matches `process.argv[1]`, and `main()`
silently never runs. Restore that file rather than debugging the analyzer.

3. Read the report in this order:
- `Skill Budget`: inventory, 2% budget, budgeted usage, and full-description pressure.
- `Description Candidates`: long descriptions where relaxed grammar saves prompt budget.
- `Duplicates`: same skill name or near-identical description/body across agent, plugin cache, and repo siblings.
- `Unused Candidates`: no recent user mention or actual `SKILL.md` read in recent session logs.
- `Root Summary`: where skills came from and whether config marks them disabled.

4. Before deleting or editing:
- Verify the kept copy exists and is loaded.
- Prefer deleting repo-local or derived duplicates when agent built-ins cover them.
- Keep repo-local skills that encode repo policy or live operations.
- Preserve trigger nouns in descriptions: product, tool, action, object.

## Analyzer Notes

- By default attempts `codex debug prompt-input` for a live Codex inventory; if unavailable, falls back to filesystem scan. Use `--no-live` to always use the filesystem scan (correct for Claude Code and other non-Codex agents).
- Standard roots scanned: `~/.agents/skills/`, `~/.claude/skills/`, `~/.codex/skills/`, `~/.codex/plugins/cache/`.
- Logs scanned: `~/.claude/projects/**/*.jsonl` (Claude Code) and `~/.codex/sessions/**/*.jsonl` (Codex). Add `--deep-logs` for archived and additional log folders.
- Budget model mirrors Codex's rule: 2% of `context_window`, token cost `ceil(utf8_bytes / 4)`. Reads `~/.codex/models_cache.json` for context window; fallback is 200,000 tokens.
- `--root-only` requires at least one `--root <path>`, skips standard roots and live inventory.
- Realpath-dedupes roots — symlinked roots do not create false duplicates.
- Duplicate names: reports description/body similarity and suggests deletion candidates when bodies are near copies. Keep priority: agent built-ins > plugin cache > personal/repo copies.
- Usage evidence is heuristic: `$skill` mentions, `use skill` patterns, and paths seen in tool-call arguments.

## Output Policy

- Suggest first; edit only when the user asks.
- If asked to apply cleanup, make small grouped commits: descriptions, deletes, config disables.
- Do not delete ignored/untracked skill dirs without naming the destination or confirming they are disposable.

## Attribution

Inspired by `steipete/agent-scripts` (`skills/skill-cleaner/SKILL.md`).
