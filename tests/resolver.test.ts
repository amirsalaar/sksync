import { describe, expect, test } from "bun:test";
import { resolveSources } from "../src/resolver";
import type { DiscoveredRepo, SksyncConfig } from "../src/types";

function makeDiscovered(name: string, skills: string[], pluginName?: string): DiscoveredRepo {
  const skillObjs = skills.map((s) => ({
    name: s,
    description: `${s} description`,
    dirPath: `/repos/${name}/${s}`,
    relPath: s,
    plugin: pluginName ?? null,
    lineCount: 20,
  }));
  return {
    marketplaceName: name,
    rootPath: `/repos/${name}`,
    plugins: pluginName
      ? [
          {
            name: pluginName,
            dirPath: `/repos/${name}/plugins/${pluginName}`,
            relPath: `plugins/${pluginName}`,
            skills: skillObjs,
            hasClaudeNative: true,
            hasAntigravityNonSkill: false,
            hasCodexNonSkill: false,
            hasMcp: false,
          },
        ]
      : [],
    standaloneSkills: pluginName ? [] : skillObjs,
    profiles: pluginName ? { default: { plugins: [pluginName], claudePlugins: [pluginName] } } : {},
  };
}

describe("resolveSources", () => {
  test("resolves conflicts deterministically (earlier source wins) and respects tags, marketplace profiles, and excludes", () => {
    const config: SksyncConfig = {
      version: 1,
      harnesses: ["codex", "claude-code"],
      tags: ["work"],
      exclude: ["banned"],
      sources: [
        { alias: "personal", repo: "me/personal", profiles: ["default"] },
        { alias: "company", repo: "org/toolkit", profiles: ["default"], whenTags: ["work"] },
        { alias: "media", repo: "org/media", whenTags: ["media"] },
      ],
    };

    const res = resolveSources(config, [
      {
        spec: config.sources[0]!,
        alias: "personal",
        discovered: makeDiscovered("personal", ["council", "prd", "banned"], "ac-core"),
      },
      {
        spec: config.sources[1]!,
        alias: "company",
        discovered: makeDiscovered("company", ["prd", "jira-ops"], "pp-dev"),
      },
      {
        spec: config.sources[2]!,
        alias: "media",
        discovered: makeDiscovered("media", ["video-edit"]),
      },
    ]);

    expect(res.skills.map((s) => s.name)).toEqual(["council", "jira-ops", "prd"]);
    expect(res.skills.find((s) => s.name === "prd")?.sourceAlias).toBe("personal");
    expect(res.conflicts).toEqual([
      { skillName: "prd", winnerSource: "personal", skippedSource: "company" },
    ]);
    expect(res.claudePlugins.map((p) => p.pluginName)).toEqual(["ac-core", "pp-dev"]);
  });

  test("suppresses self-conflict notices when one source lists the same skill as both plugin and standalone", () => {
    const config: SksyncConfig = {
      version: 1,
      harnesses: ["codex"],
      sources: [{ alias: "emil", repo: "emilkowalski/skills" }],
    };
    const skillObj = {
      name: "animate",
      description: "Animation skill",
      dirPath: "/repos/emil/skills/animate",
      relPath: "skills/animate",
      plugin: "emil",
      lineCount: 20,
    };
    const discovered: DiscoveredRepo = {
      marketplaceName: "emilkowalski",
      rootPath: "/repos/emil",
      plugins: [
        {
          name: "emil",
          dirPath: "/repos/emil",
          relPath: ".",
          skills: [skillObj],
          hasClaudeNative: false,
          hasAntigravityNonSkill: false,
          hasCodexNonSkill: false,
          hasMcp: false,
        },
      ],
      standaloneSkills: [{ ...skillObj, plugin: null }],
      profiles: {},
    };

    const res = resolveSources(config, [{ spec: config.sources[0]!, alias: "emil", discovered }]);
    expect(res.skills.map((s) => s.name)).toEqual(["animate"]);
    expect(res.conflicts).toEqual([]);
  });
});
