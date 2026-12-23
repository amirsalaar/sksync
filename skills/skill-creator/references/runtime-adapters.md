# Runtime Adapters & Skill Update Hygiene

Read this reference when running `skill-creator` across harnesses (Claude Code, Codex, Antigravity/Gemini CLI, Pi, Hermes, Cowork, Claude.ai) or when modifying a read-only installed skill.

---

## Cross-Harness Skill Locations

- **Shared personal root:** `~/.agents/skills/<skill-name>/` (recognized by Codex, Pi, Hermes, Antigravity, Gemini CLI, Copilot CLI, and `sksync`).
- **Claude Code:** `~/.claude/skills/<skill-name>/` or plugin marketplace packs (`plugins/<pack>/skills/<skill-name>/`).
- **Codex:** Reads `~/.agents/skills` and `$CODEX_HOME/skills` (`~/.codex/skills`), plus optional `agents/openai.yaml` for UI metadata, MCP dependencies, and invocation policy (see [references/openai-yaml.md](references/openai-yaml.md)).
- **Dual-purpose marketplace & `sksync` repos:**
  - Standalone skills live in `skills/<skill-name>/` and are registered in `catalog/marketplace.json` (`skills` + `profiles.<name>.skills`).
  - Cohesive plugin packs live in `plugins/<pack>/skills/<skill-name>/` (bump `plugins/<pack>/plugin.json` when changed).
  - Run marketplace generator/validator scripts if present, then sync via `sksync sync`—never edit symlinks or plugin cache directories directly.

---

## Environment-Specific Workflow Adjustments

### Codex / Antigravity / Gemini CLI (Subagents + Shell, Optional `claude -p`)
- **Stages 1–3 & 5** (scaffolding, authoring, paired subagent evals, grading, `aggregate_benchmark.py`, `eval-viewer/generate_review.py`, `quick_validate.py`, `package_skill.py`, and Track B pressure testing) all work natively using your harness's subagent tool and Python 3.
- **Stage 4 (`scripts/run_loop.py`):** The automated description optimizer invokes `claude -p`. If `claude` CLI is installed and authenticated on the machine, it works directly; otherwise, evaluate the 20-query trigger set by running single-turn subagents with only the candidate `available_skills` metadata list and iterating on held-out test failures.

### Cowork / Headless VM (Subagents, No Local Display)
- Parallel paired runs, grading, benchmarking, and `run_loop.py` work normally (run prompts serially if timeouts occur).
- **Eval viewer:** Pass `--static <output-path.html>` to `eval-viewer/generate_review.py` to generate a standalone HTML file instead of starting a localhost server, and share the link/path with the user.
- **Important:** Always generate the static eval viewer **before** evaluating outputs yourself so the human sees examples first.
- When the user clicks **"Submit All Reviews"**, the static viewer downloads `feedback.json`; read it from the downloaded path for the next iteration.

### Claude.ai (No Subagents, No `claude` CLI)
- **Test cases:** Run each test prompt yourself sequentially after reading the drafted `SKILL.md` (skip baseline runs, since you share context). Human review compensates for lack of isolation.
- **Review:** Present prompts and outputs inline (or save output files for download) instead of launching the HTML viewer.
- **Skip:** Quantitative benchmarking, blind A/B comparison, and `run_loop.py` description optimization.
- **Packaging:** `python3 -m scripts.package_skill <path>` works anywhere with Python and a filesystem.

---

## Updating an Existing / Installed Skill

- **Preserve the original name & policy:** Keep the exact directory name, `name` frontmatter field, and any existing `agents/openai.yaml` `policy`/`dependencies` unless the user explicitly asks to change them.
- **Copy before editing read-only installs:** If the installed path is read-only or inside a plugin cache, copy to `/tmp/<skill-name>/`, edit there, validate, and package or move back cleanly.
- **Snapshot before editing:** Copy the original version to `<workspace>/skill-snapshot/` before making edits so Track A baseline runs compare `new_skill` against `old_skill`.
