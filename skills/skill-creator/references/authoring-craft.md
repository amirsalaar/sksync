# Authoring Craft for High-Reliability Skills

Read this reference when designing or refactoring instruction wording, diagnosing why an agent misapplies a rule, cutting token bloat, or deciding whether a flowchart helps.

---

## 1. Match the Form to the Failure

Before writing or editing guidance, classify the baseline failure observed without the skill. The wording form that fixes one failure class measurably backfires on another.

| Baseline Failure | Right Form | Wrong Form |
|---|---|---|
| **Discipline:** Skips/violates a rule under pressure (knows better, rationalizes anyway) | Authority + explicit loophole negations + rationalization table + red flags | Soft guidance (*"prefer..."*, *"consider..."*) |
| **Shaping:** Complies, but output has the wrong shape (bloated, restated spec, buried verdict) | Positive recipe or contract stating what the output IS—its parts, in order | Prohibition list (*"don't restate"*, *"never narrate"*) |
| **Omission:** Drops a required item from an output it already produces | Structural: REQUIRED field or slot in the template it fills in | Prose reminders placed near the template |
| **Conditional:** Behavior should vary by situation | Conditional keyed to an observable predicate (*"If `brief.md` exists, link it"*) | Unconditional rule + exemption clauses |

### Why Prohibitions Backfire on Shaping Problems

Negative constraints (`"Do not X"`) require activating the concept of `X` in context, triggering ironic rebound under distractor load and inviting negotiation against competing incentives (like *"be thorough"*). In head-to-head wording tests on output shaping, prohibition arms produced more unwanted content than positive recipes and often performed worse than a no-guidance control. A positive recipe leaves nothing to negotiate: the output matches the stated shape or it does not.

### Universal Wording Rules

- **Match specificity to risk (degrees of freedom):** Give the agent room to choose when multiple approaches are reasonable. Describe desired outcomes and decision criteria for open-ended work; reserve fixed sequences, narrow parameters, and deterministic scripts for genuinely fragile or high-risk operations. Distinguish hard requirements from optional local conventions, and do not turn a single past failure or personal preference into a universal rule.
- **Explain the why by default:** For capability and technique instructions, state *why* a step matters so modern frontier models generalize across novel inputs without `ALL CAPS` overtriggering.
- **No nuance clauses:** Appending *"unless it matters"* or *"when appropriate"* reopens negotiation and turns consistent recipes noisy. Express real exceptions as separate conditionals on observable predicates.
- **Exemption clauses don't scope cleanly:** *"This length limit doesn't apply to code blocks"* still suppresses code blocks. Restructure the rule so it cannot reach the exempt section.

---

## 2. Micro-Testing Wording Before Full Scenarios

Full end-to-end evals and pressure scenarios are the final gate, but slow per iteration. Fast-test candidate wording first:

1. **Fresh context per sample:** One single-shot subagent or API call per rep. Put the candidate guidance inside its realistic surrounding `SKILL.md` (not in isolation); send a realistic task that tempts the baseline failure.
2. **Always run a no-guidance control:** If the control does not exhibit the failure, stop—do not add unnecessary instructions.
3. **5+ reps per variant:** Single samples hide flakiness.
4. **Manually read every flagged match:** Automated string/regex counts overstate both passes and failures (template echoes and quoted counter-examples masquerade as hits).
5. **Treat variance as a metric:** Good wording converges across reps. Five different interpretations across five reps means the form is not binding—tighten the form before adding more words.

---

## 3. Persuasion Principles (Scoped Strictly to Skill Type)

Empirical research (Cialdini, 2021; Meincke et al., 2025, $N = 28{,}000$ LLM conversations, compliance 33% → 72%) shows LLMs respond to human social-influence patterns when facing competing pressures. Apply them selectively—overusing authority on non-discipline skills causes rigid over-correction.

| Skill Type | Use | Avoid |
|---|---|---|
| **Discipline-enforcing** | **Authority** (*"No exceptions"*), **Commitment** (explicit checklists / announcing rule), **Scarcity** (*"Immediately before proceeding"*), **Social Proof** (*"X without Y fails every time"*) | Liking, Reciprocity |
| **Capability / Technique** | Explain-the-why + moderate imperative clarity + **Unity** (*"our codebase"*) | Heavy `ALL CAPS` authority |
| **Collaborative / Review** | **Unity** + **Commitment** | Authority, Liking (creates sycophancy) |
| **Reference** | Neutral clarity only | All persuasion |

**Ethical gate:** Only use compliance framing to protect genuine user interests (preventing predictable failure modes), never to manufacture false urgency.

---

## 4. Skill Discovery Optimization (SDO)

### Description Examples

```yaml
# BAD: Summarizes workflow — agents execute the summary and skip SKILL.md
description: Use for TDD - write failing test first, implement minimal code, then refactor.

# BAD: Vague, missing triggers
description: Helps with async testing.

# BAD: First-person or leaks irrelevant tech
description: I help debug flaky tests that use setTimeout or sleep.

# GOOD: Triggering conditions & symptoms only, third-person, no workflow summary
description: Use when tests have race conditions, timing dependencies, or pass and fail inconsistently.

# GOOD: Technology-specific skill with explicit trigger
description: Use when configuring React Router authentication redirects or protected route guards.
```

### Naming, Keywords & Negative Boundaries

- Prefer active, verb-first or problem-specific kebab-case names (`condition-based-waiting` over `async-test-helpers`).
- Seed concrete searchable terms in `description` and the top of `SKILL.md`: exact error strings, symptoms (*flaky, hanging, stale*), synonyms, and tool/file-type names.
- Add concise negative exclusions in `description` **only** when they prevent likely misrouting (e.g., *"Do not use for one-step edits or read-only Q&A"*); avoid exhaustive capability lists and catchalls that attract unrelated requests.

### Token Compression Techniques

Empirical studies (SkillsBench, SkillReducer) show trimming non-actionable prose improves pass rates by reducing context distraction:

- **Size budgets:** `<500` words for every-session bootstrap skills; `<20,000` bytes (`wc -c SKILL.md`) for on-demand skills.
- **Offload reference tables & edge-case branches** to `references/` with explicit *"Read `references/X.md` when..."* pointers.
- **Defer CLI flags to `--help`:** write *"Run `tool --help` for flags"* instead of listing 20 flags inline.
- **Compress examples:** keep one complete, runnable example in the primary language; strip conversational filler and session dates (*"In session 2026-03-10 we noticed..."*).
- **Avoid `@` eager links** to other skills; cross-reference by skill name only.

---

## 5. When Flowcharts Earn Their Place

Use a small inline Graphviz/Mermaid flowchart **only** for:
- Non-obvious decision branches where an agent reliably chooses the wrong path
- Process loops where agents stop too early
- *"When to use A vs. B"* routing

**Never** use flowcharts for reference tables, linear numbered steps, or code snippets. Always give nodes semantic labels (never `step1`, `helper2`).
