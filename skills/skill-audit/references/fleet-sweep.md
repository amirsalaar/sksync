# Fleet Sweep Reference

Detailed CLI flags, analyzer behavior, and cleanup rules for `scripts/skill-audit.ts`.

## Command Variants

Resolve `$SA` as shown in `SKILL.md`, then run:

```bash
# Default: 3-month session log scan + live Codex inventory (fallback to filesystem)
node --experimental-strip-types "$SA" --months 3

# Skip log scanning (faster)
node --experimental-strip-types "$SA" --no-logs

# Filesystem scan only, skip live Codex inventory (preferred for Claude Code / non-Codex)
node --experimental-strip-types "$SA" --no-live --no-logs

# Wider log window including archived/extra log folders
node --experimental-strip-types "$SA" --months 6 --max-log-mb 800 --deep-logs

# Override context window and budget percent
node --experimental-strip-types "$SA" --context-tokens 200000 --budget-percent 2 --no-logs

# Scan only specific roots
node --experimental-strip-types "$SA" --root ~/.agents/skills --root-only --no-logs

# JSON output for scripting
node --experimental-strip-types "$SA" --json --no-logs
```

## Troubleshooting

If the analyzer prints nothing and exits `0`, `scripts/package.json` declaring `{"type": "module"}` is missing. Without it, Node loads `.ts` as CommonJS, the `import.meta.url` entrypoint guard never matches `process.argv[1]`, and `main()` silently never runs. Restore `scripts/package.json` rather than debugging the analyzer.

## Analyzer Notes

- **Live vs. filesystem:** Attempts `codex debug prompt-input` for live Codex inventory and falls back to filesystem scan if unavailable. Pass `--no-live` for non-Codex agents.
- **Standard roots scanned:** `~/.agents/skills/`, `~/.claude/skills/`, `~/.codex/skills/`, `~/.codex/plugins/cache/`.
- **Logs scanned:** `~/.claude/projects/**/*.jsonl` (Claude Code) and `~/.codex/sessions/**/*.jsonl` (Codex). Add `--deep-logs` for archived and additional log folders.
- **Budget model:** Mirrors Codex's rule: 2% of `context_window`, token cost `ceil(utf8_bytes / 4)`. Reads `~/.codex/models_cache.json` for context window; fallback is `200,000` tokens.
- **`--root-only`:** Requires at least one `--root <path>`; skips standard roots and live inventory.
- **Symlinks & duplicates:** Realpath-dedupes roots so symlinked roots do not create false duplicates. For duplicate names, reports description/body similarity and suggests deletion candidates when bodies are near copies. Keep priority: agent built-ins > plugin cache > personal/repo copies.
- **Usage heuristics:** Combines `$skill` mentions, `use skill` patterns, and skill paths seen in tool-call arguments.

## Cleanup Guardrails

- Verify the kept copy exists and is actually loaded before deleting a duplicate.
- Prefer deleting repo-local or derived duplicates when agent built-ins cover them.
- Keep repo-local skills that encode repo policy or live operations.
- Preserve trigger nouns when tightening descriptions: product, tool, action, object.
- Suggest first; edit or delete only when the user asks.
- When applying cleanup, make small grouped commits (descriptions, deletes, config disables).
- Never delete ignored/untracked skill directories without naming them and confirming they are disposable.
