---
name: skill-audit
description: >-
  Use when auditing an Agent Skill before adding, keeping, or pruning it, or sweeping installed
  skills for prompt budget, duplicates, and unused entries. Do not trigger on ordinary code reviews.
license: MIT
---

# skill-audit

Audit Agent Skills across two modes: **Fleet Sweep** (quantitative inventory, prompt budget, duplicates, and usage across installed roots) and **Skill Review** (qualitative 6-point rubric for vetting a candidate or flagged skill). Default bias: **reject or prune** anything a modern coding model already does natively without a skill.

Pick the mode that fits the request—or run **Mode 1** to find candidates and **Mode 2** to grade them.

## Mode 1: Fleet Sweep (Budget, Duplicates, Usage)

Use when trimming skill prompt budget, finding duplicate skills across roots/caches, checking unused skills from session logs, or auditing enabled/disabled skill roots. Works with Claude Code, Codex, and any agent loading `~/.agents/skills/`.

1. Resolve the analyzer script path (never hardcode a versioned plugin cache path):

```bash
ROOT="${CLAUDE_PLUGIN_ROOT:-${PLUGIN_ROOT:-}}"
if [ -n "$ROOT" ] && [ -f "$ROOT/skills/skill-audit/scripts/skill-audit.ts" ]; then
  SA="$ROOT/skills/skill-audit/scripts/skill-audit.ts"
else
  SA="$(ls -d ~/.agents/skills/skill-audit ~/.claude/skills/skill-audit \
    ~/.codex/skills/skill-audit 2>/dev/null | head -1)/scripts/skill-audit.ts"
fi
```

2. Run the analyzer (add `--no-live` for non-Codex agents, `--no-logs` for a fast scan; see [references/fleet-sweep.md](references/fleet-sweep.md) for all flags, analyzer notes, and cleanup guardrails):

```bash
node --experimental-strip-types "$SA" --months 3
```

3. Read the report in order:
   - `Skill Budget`: inventory, 2% budget, budgeted usage, and full-description pressure.
   - `Description Candidates`: long descriptions where tighter phrasing saves prompt budget.
   - `Duplicates`: same name or near-identical body across agent roots, plugin caches, and repo siblings.
   - `Unused Candidates`: no recent user mention or `SKILL.md` read in session logs.
   - `Root Summary`: skill origins and disabled status.

4. Suggest first; edit or delete only with user approval. Route questionable or high-cost entries into **Mode 2**.

## Mode 2: Skill Review (6-Point Audit Rubric)

Use before adding a third-party skill/marketplace, when investigating `sksync doctor` `LONG_DESCRIPTION` / `PROMPT_BUDGET_HIGH` warnings, or when grading skills flagged by Mode 1. Read `SKILL.md`, every file in `references/`, and every file in `scripts/` (never judge from description alone).

1. **Native-Knowledge / Fluff Test:** Does it teach concrete repo/tool facts, non-obvious workflows, hard guardrails, or verified failure modes that frontier models get wrong? **Reject** generic engineering hygiene or verbose examples the model already follows.
2. **Currency vs. Modern Models & Harnesses:** Flag dated advice conflicting with current harnesses (missing strict JSON Schema where needed, ignoring prompt caching / deferred tool loading / code-mode, non-standard MCP tool naming instead of `mcp__server__tool`, legacy chain-of-thought workarounds).
3. **Prompt-Budget & Description Hygiene:** Description starts with `"Use when..."`, covers **only** triggering conditions (never a workflow summary), and stays `<= 400` chars (aim `<= 250`). Body `< 500` lines / `< 20 KB` with deep material in `references/`. Rare one-off procedures belong in project docs, not global skills.
4. **Portability, Suite Coupling & Dead Artifacts:** If `sksync` is installed, run `sksync validate <path> --strict` to catch `SKILL_ONLY_PLUGIN`, `NON_PORTABLE_COMMANDS`, `HOOK_PATH_NOT_PORTABLE`, and `PLUGIN_ROOT_DOT`. Flag unresolved citations, broken relative links, uninstalled sibling refs, and verbatim duplication between `SKILL.md` and `references/`.
5. **Script & Security Check:** Inspect all `scripts/` and shell snippets for unescaped interpolation into JSON/SQL/shell, broken templates, unbounded destructive commands, credential scraping, suspicious network calls, or prompt-injection / silent exfiltration patterns.
6. **Independent Second Opinion (Optional):** For borderline or high-cost skills, run an isolated headless review with no conversation context:

```bash
pi -p --no-session --no-tools --no-skills --no-context-files --model <reviewer-model> \
  "Audit this Agent Skill strictly for practicality, currency, security, and prompt-budget ROI. Output Verdict (APPROVE|TRIM|REPLACE|REJECT), scores /10, and 3-5 concrete bullet citations.

$(cat SKILL.md)"
```

## Decision Matrix & Output

| Verdict | Action |
| --- | --- |
| **APPROVE** | High leverage, current, clean scripts, lean description. Install/keep (`sksync add` or direct install). |
| **TRIM** | Good core buried in fluff. Move detail to `references/`, tighten description `<= 250` chars, or scope to project (`sksync add -p`). |
| **REPLACE** | Vendored copy of an actively maintained upstream repo. Delete local copy and track upstream (`sksync add --sparse`). |
| **REJECT** | Generic knowledge, dated/conflicting advice, broken scripts, unsafe instructions, or weak ROI. Remove (`sksync remove` or delete/disable). |

Report concisely:
- **Verdict:** `APPROVE` | `TRIM` | `REPLACE` | `REJECT`
- **Scores:** Practicality `X/10` · Currency `Y/10` · ROI `Z/10`
- **Evidence:** 3-5 terse bullets citing concrete file paths/lines/issues
- **Action:** Exact command or edit (require explicit user approval before deleting unless already authorized)

## Attribution

Fleet-sweep analyzer inspired by `steipete/agent-scripts` (`skills/skill-cleaner/SKILL.md`).
