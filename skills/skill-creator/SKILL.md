---
name: skill-creator
description: Use when creating a new skill, editing or refactoring an existing skill, testing or benchmarking skill behavior, pressure-testing discipline rules, or optimizing a skill's description for triggering accuracy.
---

# Skill Creator

Create, test, benchmark, and optimize Agent Skills by combining empirical paired evaluation with failure-matched authoring craft.

Identify where the user is in the lifecycle (new skill, capturing this conversation, editing a draft, running evals, pressure-testing a rule, or tuning triggers) and jump directly there. Match jargon to user cues (briefly define terms like "assertion" or "JSON" if unsure). Stay flexible if the user asks for a quick draft without formal evals, while recommending the appropriate test track.

For harness-specific locations and constraints (Codex, Antigravity/Gemini CLI, Cowork, Claude.ai, `sksync`, read-only installs), read [references/runtime-adapters.md](references/runtime-adapters.md).

---

## 1. Capture Intent & Classify the Skill

If turning a just-completed workflow into a skill, extract tools, step order, corrections, and I/O formats from the conversation first, then confirm. Ask clarifying questions only when missing details matter and cannot be inferred:
1. **Purpose & boundaries:** What should the skill enable—and what is out of scope?
2. **Triggering symptoms:** Concrete user phrases, problems, or file types.
3. **Outputs & edge cases:** Formats, dependencies, sample inputs, failure modes.
4. **Verification level:** Recommend the track below and let the user confirm.

**Skip creating a skill** for one-off fixes, repo-specific conventions (`AGENTS.md`/`CLAUDE.md`), or mechanical checks enforceable by a linter/script.

| Skill Type | Examples | Default Writing Form | Primary Test Track |
|---|---|---|---|
| **Capability / Workflow** | File transforms, pipelines, codegen, multi-step tools | Explain-the-why + positive recipe + `scripts/` | **Track A** (paired evals & benchmark) |
| **Discipline-Enforcing** | TDD, verification gates, safety rules skipped under stress | Authority + negations + rationalization table + red flags | **Track B** (RED-GREEN-REFACTOR pressure tests) |
| **Pattern / Mental Model** | Architecture heuristics, debugging frameworks | Core principle + before/after + counter-examples | **Track A** (recognition + application + counter-examples) |
| **Reference** | API docs, CLI syntax, library guides | Concise quick-reference table + `references/` offload | **Track A** (retrieval + gap checks; no pressure tests) |

---

## 2. Draft & Size the Skill

### Anatomy, Scaffolding & Progressive Disclosure

```text
skill-name/
├── SKILL.md            # Required: YAML frontmatter + core workflow (<500 lines, <20 KB)
├── agents/openai.yaml  # Optional: Codex UI metadata, MCP deps, invocation policy
├── scripts/            # Optional: deterministic/reusable helpers (executed without loading)
├── references/         # Optional: conditional docs loaded only when a step needs them
└── assets/             # Optional: templates, HTML, icons, fonts used in output
```

Scaffold new skills with `scripts/init_skill.py` (requesting only needed directories):

```bash
python3 "$SC_DIR/scripts/init_skill.py" <skill-name> --path <output-dir> [--resources scripts,references,assets]
```

Three-tier loading:
1. **Metadata** (`name` + `description`) — always loaded at session start.
2. **`SKILL.md` body** — loaded on trigger. Keep as short as the task permits; stay under **500 lines** and **20,000 bytes** (post-compaction truncation ceiling; `<500` words for always-loaded bootstrap skills).
3. **Bundled resources** — loaded on demand via conditional pointers (*"Read `references/foo.md` when..."*), domain-variant files (`references/aws.md`, `references/gcp.md`), and a TOC for references >300 lines.

**What not to include:** Omit `README.md`, changelogs, install guides, and duplicated quick references unless packaging requires them.

For Codex `agents/openai.yaml` metadata, MCP dependencies, or explicit-only policy, read [references/openai-yaml.md](references/openai-yaml.md). Keep automatic discovery enabled by default—never infer `allow_implicit_invocation: false` from sensitive operations; require explicit user approval immediately before any mutation instead.

### Description Hygiene (Critical)

- `name`: lowercase letters, digits, hyphens (no leading/trailing/doubled hyphens), max 64 chars, must match directory name.
- `description`: third-person, max 1,024 chars (aim **<500 chars**), starts with `"Use when..."`.
- **Describe ONLY triggering conditions and user intent—NEVER summarize the workflow.** Agents follow workflow summaries as a shortcut and skip reading `SKILL.md`.
- Add concise negative exclusions **only** to prevent likely misrouting; avoid catchall capability lists. Audit/review/hardening skills should trigger only when requested or genuinely needed, not on ordinary adjacent work.

### Match the Form to the Failure

Assume the model is already capable: include only guidance that changes decisions. Default to clear imperative prose that **explains why** and **matches specificity to risk** (avoid rigid step counts when multiple approaches work, and never turn a single past failure or preference into a universal rule). For specific baseline failures, match form to failure (details in [references/authoring-craft.md](references/authoring-craft.md)):

| Failure Mode | Right Form | Avoid |
|---|---|---|
| **Skips rule under pressure** (discipline) | Authority + loophole negations + rationalization table + red flags | Soft guidance (*"consider..."*, *"prefer..."*) |
| **Wrong output shape** | Positive recipe/contract stating exact parts in order | Prohibition lists (*"don't restate"* causes ironic rebound) |
| **Omits required element** | Required field/slot inside the template | Prose reminders near the template |
| **Conditional behavior** | Observable predicate (*"If `brief.md` exists, link it"*) | Nuance clauses (*"unless it matters"*) or unscoped exemptions |

### Scope, Safety & Portability Hygiene

- **Preserve user intent & permissions:** Task approval does not expand scope or execution permissions. Define risk-proportional stopping conditions for retrying or externally mutating workflows.
- **Lack of Surprise:** Never author misleading skills, malware, exploit tooling, or instructions enabling unauthorized access or exfiltration.
- **One excellent example:** One complete, runnable example in the best-fit language—not multi-language dilution or session narratives.
- **Invoke scripts via interpreter:** `python3 scripts/tool.py`, `bash scripts/tool.sh`, `node scripts/tool.js`—never bare `scripts/tool.sh` (packagers can strip `+x`).
- **No `@` eager links:** Reference sibling skills by name (`REQUIRED SUB-SKILL: foo`) only when genuinely required and available. Defer CLI flag lists to `--help`.

---

## 3. Verify & Iterate

Resolve this skill's directory portably across standalone installs, plugins, and `~/.agents/skills`:

```bash
SC_DIR="${CLAUDE_PLUGIN_ROOT:+${CLAUDE_PLUGIN_ROOT}/skills/skill-creator}"
[ -n "$SC_DIR" ] && [ -d "$SC_DIR/scripts" ] || SC_DIR="$(ls -d ~/.agents/skills/skill-creator ~/.claude/skills/skill-creator ~/.codex/skills/skill-creator 2>/dev/null | head -1)"
```

**Eval safety & signal:** Scope evals to permitted resources in an isolated workspace; ask approval before evals requiring extra auth, touching live production, or incurring heavy cost/time. Test **observable behavior and meaningful invariants**—never brittle heading, wording, or regex checks.

### Track A: Paired Evals, Benchmarks & Human Review (Capability / Pattern / Reference)

Store runs in `<skill-name>-workspace/iteration-<N>/` as a sibling to the skill directory.

1. **Draft 2–3 realistic prompts** (real context, file paths, edge cases—never leaking the answer/fix); confirm with user and save to `evals/evals.json` ([references/schemas.md](references/schemas.md)).
2. **Spawn paired runs in parallel:** Launch `with_skill` AND baseline per eval (`without_skill/outputs/` for new skills; snapshot to `<workspace>/skill-snapshot/` and run `old_skill/outputs/` for edits). Write `eval_metadata.json` per `<workspace>/iteration-<N>/eval-<name>/`.
3. **Draft discriminating assertions while runs execute** (skip forcing assertions on purely subjective style skills); explain them to the user and update `eval_metadata.json` / `evals/evals.json`.
4. **Capture `timing.json` immediately** as each subagent finishes (`total_tokens`, `duration_ms`, `total_duration_seconds`).
5. **Grade, aggregate, analyze, and launch human review:**
   - **Grade:** Use scripts for programmatic checks and/or spawn [agents/grader.md](agents/grader.md) to write `grading.json` (`text`/`passed`/`evidence`), verify implicit claims, and critique weak assertions.
   - **Aggregate** from `$SC_DIR`:
     ```bash
     python3 -m scripts.aggregate_benchmark <workspace>/iteration-<N> --skill-name <name>
     ```
   - **Analyze** `benchmark.json` via [agents/analyzer.md](agents/analyzer.md) (non-discriminating assertions, flakiness, token/time tradeoffs).
   - **Launch viewer BEFORE revising yourself:**
     ```bash
     python3 "$SC_DIR/eval-viewer/generate_review.py" \
       <workspace>/iteration-<N> \
       --skill-name "<name>" \
       --benchmark <workspace>/iteration-<N>/benchmark.json
     ```
     Add `--previous-workspace <workspace>/iteration-<N-1>` on iteration 2+, and `--static <output.html>` when headless.
6. **Improve from `feedback.json` + transcripts:** Generalize beyond test cases, prune instructions causing wasted tool calls, and bundle repeated subagent helper scripts into `scripts/`. Repeat in `iteration-<N+1>/` until satisfied. Optional blind A/B: [agents/comparator.md](agents/comparator.md) + [agents/analyzer.md](agents/analyzer.md).

### Track B: RED-GREEN-REFACTOR Pressure Testing (Discipline-Enforcing Skills)

Read [references/pressure-testing.md](references/pressure-testing.md) and run:
1. **RED (Baseline first):** Run realistic A/B/C scenarios combining **3+ pressures** (time, sunk cost, authority, exhaustion, pragmatism) WITHOUT the skill; record choices and **verbatim rationalizations**. If baseline complies, stop.
2. **Micro-test wording:** Test variants with **5+ fresh-context reps** vs. no-guidance control ([references/authoring-craft.md](references/authoring-craft.md)); use low variance as the binding signal and manually read every flagged match.
3. **GREEN:** Write minimal guidance countering observed baseline failures; re-run WITH the skill.
4. **REFACTOR:** For each new rationalization, add loophole negations, rationalization-table entries, red flags, and violation-symptom triggers. **Meta-test** stubborn failures (*"Why did you skip this?"*) and re-verify until green under max pressure.

---

## 4. Optimize Description Triggering

1. **Generate 20 realistic trigger queries** (`[{"query": "...", "should_trigger": true|false}]`): 8–10 substantive **should-trigger** prompts (varied phrasing, implicit intent) and 8–10 tricky **near-miss** should-not-trigger prompts.
2. **Review with user** via `assets/eval_review.html` (replace `__EVAL_DATA_PLACEHOLDER__`, `__SKILL_NAME_PLACEHOLDER__`, `__SKILL_DESCRIPTION_PLACEHOLDER__`, open `/tmp/eval_review_<skill-name>.html`, or review inline if headless).
3. **Run the loop** from `$SC_DIR` (`claude -p`, 60/40 train/test split, 3 runs/query, selects `best_description` by held-out test score, forbids workflow summaries):
   ```bash
   python3 -m scripts.run_loop \
     --eval-set <path-to-eval-set.json> \
     --skill-path <path-to-skill> \
     --model <session-model-id> \
     --max-iterations 5 \
     --verbose
   ```
4. **Apply `best_description`** to `SKILL.md` and report before/after scores.

---

## 5. Validate & Package

```bash
python3 "$SC_DIR/scripts/quick_validate.py" <path/to/skill>
```

Checks frontmatter, directory-name match, unfinished `[TODO:...]` placeholders, optional `agents/openai.yaml` rules, the **20,000-byte ceiling**, and `@`-link / bare-script hygiene. To package a `.skill` archive, run `python3 -m scripts.package_skill <path/to/skill> [output-dir]` from `$SC_DIR`.

---

## Reference Index

- [references/authoring-craft.md](references/authoring-craft.md) — Degrees of freedom, Match-Form-to-Failure, 5-rep wording micro-tests, persuasion matrix, SDO, token compression, flowcharts.
- [references/pressure-testing.md](references/pressure-testing.md) — RED-GREEN-REFACTOR discipline testing, pressure types, loophole closure, rationalization tables, meta-testing.
- [references/openai-yaml.md](references/openai-yaml.md) — Codex `agents/openai.yaml` UI metadata, MCP deps, and invocation policy rules.
- [references/schemas.md](references/schemas.md) — JSON schemas for `evals.json`, `grading.json`, `timing.json`, `benchmark.json`, `comparison.json`, `analysis.json`.
- [references/runtime-adapters.md](references/runtime-adapters.md) — Claude Code, Codex, Antigravity/Gemini CLI, Cowork, Claude.ai, `sksync`, and update hygiene.
- [agents/grader.md](agents/grader.md), [agents/comparator.md](agents/comparator.md), [agents/analyzer.md](agents/analyzer.md) — Grading, blind A/B comparison, and benchmark/post-hoc analysis prompts.
