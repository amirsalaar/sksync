import { describe, expect, test } from "bun:test";
import {
  buildSelectableItems,
  detectNativePluginPrompts,
  shouldPromptAdd,
  shouldPromptHarnesses,
} from "../src/prompts";
import type { DiscoveredRepo, SourceSpec } from "../src/types";

const sampleRepo: DiscoveredRepo = {
  marketplaceName: "acme",
  rootPath: "/tmp/acme",
  plugins: [
    {
      name: "dev-pack",
      dirPath: "/tmp/acme/plugins/dev-pack",
      relPath: "plugins/dev-pack",
      skills: [
        {
          name: "review",
          description: "Review PRs",
          dirPath: "/tmp/acme/plugins/dev-pack/skills/review",
          relPath: "plugins/dev-pack/skills/review",
          plugin: "dev-pack",
          lineCount: 20,
        },
      ],
      hasClaudeNative: true,
      hasAntigravityNonSkill: true,
      hasCodexNonSkill: false,
      hasMcp: false,
    },
  ],
  standaloneSkills: [
    {
      name: "notes",
      description: "Take structured notes",
      dirPath: "/tmp/acme/skills/notes",
      relPath: "skills/notes",
      plugin: null,
      lineCount: 15,
    },
  ],
  profiles: { dev: { plugins: ["dev-pack"], skills: ["notes"] } },
};

describe("interactive add prompt helpers", () => {
  test("shouldPromptAdd only activates on TTY with no filters, no --all, no --dry-run, no --json", () => {
    const baseSpec: SourceSpec = { repo: "acme/skills" };
    expect(
      shouldPromptAdd({
        spec: baseSpec,
        flags: new Set(),
        jsonOut: false,
        dryRun: false,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(true);

    expect(
      shouldPromptAdd({
        spec: baseSpec,
        flags: new Set(["--all"]),
        jsonOut: false,
        dryRun: false,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(false);

    expect(
      shouldPromptAdd({
        spec: { repo: "acme/skills", profile: undefined, skills: ["notes"] } as SourceSpec,
        flags: new Set(),
        jsonOut: false,
        dryRun: false,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(false);

    expect(
      shouldPromptAdd({
        spec: baseSpec,
        flags: new Set(),
        jsonOut: true,
        dryRun: false,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(false);

    expect(
      shouldPromptAdd({
        spec: baseSpec,
        flags: new Set(),
        jsonOut: false,
        dryRun: true,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(false);

    expect(
      shouldPromptAdd({
        spec: baseSpec,
        flags: new Set(),
        jsonOut: false,
        dryRun: false,
        isStdinTTY: false,
        isStdoutTTY: true,
      }),
    ).toBe(false);
  });

  test("detectNativePluginPrompts and buildSelectableItems match harness payloads", () => {
    const avail = detectNativePluginPrompts(
      sampleRepo,
      ["claude-code", "antigravity", "codex"],
      { repo: "acme/skills" },
    );
    expect(avail).toEqual({ claude: true, antigravity: true, codex: false });

    const alreadyOpted = detectNativePluginPrompts(
      sampleRepo,
      ["claude-code", "antigravity"],
      { repo: "acme/skills", claudePlugins: true, nativePlugins: { antigravity: true } },
    );
    expect(alreadyOpted).toEqual({ claude: false, antigravity: false, codex: false });

    const items = buildSelectableItems(sampleRepo);
    expect(items.map((i) => i.value)).toEqual(["plugin:dev-pack", "skill:notes"]);
    expect(items[0]?.hint).toContain("1 skill");
    expect(items[0]?.hint).toContain("native: claude/antigravity");
  });

  test("shouldPromptHarnesses only activates on TTY without explicit --harnesses, --dry-run, or --json", () => {
    expect(
      shouldPromptHarnesses({
        explicitHarnesses: [],
        flags: new Set(),
        jsonOut: false,
        dryRun: false,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(true);
    expect(
      shouldPromptHarnesses({
        explicitHarnesses: ["codex"],
        flags: new Set(),
        jsonOut: false,
        dryRun: false,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(false);
    expect(
      shouldPromptHarnesses({
        explicitHarnesses: [],
        flags: new Set(),
        jsonOut: true,
        dryRun: false,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(false);
    expect(
      shouldPromptHarnesses({
        explicitHarnesses: [],
        flags: new Set(),
        jsonOut: false,
        dryRun: true,
        isStdinTTY: true,
        isStdoutTTY: true,
      }),
    ).toBe(false);
  });
});
