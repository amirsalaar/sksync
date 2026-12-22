import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverRepo } from "../src/discovery";
import { runDoctor } from "../src/doctor";
import { projectToHarnesses } from "../src/harnesses";
import { resolvePaths } from "../src/paths";
import { resolveSources } from "../src/resolver";
import type { SksyncConfig, SksyncState } from "../src/types";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("cross-harness native plugin discovery & deduplication", () => {
  test("classifies non-skill components accurately and skips skill-only packs for Antigravity and Codex", () => {
    const repo = makeTmp("sksync-np-repo-");
    mkdirSync(join(repo, "catalog"), { recursive: true });
    mkdirSync(join(repo, "plugins/skill-only/skills/solo-skill"), { recursive: true });
    mkdirSync(join(repo, "plugins/claude-cmds/skills/cmd-skill"), { recursive: true });
    mkdirSync(join(repo, "plugins/claude-cmds/commands"), { recursive: true });
    mkdirSync(join(repo, "plugins/claude-cmds/hooks"), { recursive: true });
    mkdirSync(join(repo, "plugins/rich-agy/skills/agy-skill"), { recursive: true });
    mkdirSync(join(repo, "plugins/rich-agy/rules"), { recursive: true });
    mkdirSync(join(repo, "plugins/rich-codex/skills/cx-skill"), { recursive: true });
    mkdirSync(join(repo, "plugins/rich-codex/scripts"), { recursive: true });

    writeFileSync(
      join(repo, "catalog/marketplace.json"),
      JSON.stringify({
        name: "multi-mp",
        plugins: [
          { source: { type: "local", path: "./plugins/skill-only" } },
          { source: { type: "local", path: "./plugins/claude-cmds" } },
          { source: { type: "local", path: "./plugins/rich-agy" } },
          { source: { type: "local", path: "./plugins/rich-codex" } },
        ],
      }),
    );
    writeFileSync(join(repo, "plugins/skill-only/plugin.json"), JSON.stringify({ name: "skill-only" }));
    writeFileSync(join(repo, "plugins/skill-only/skills/solo-skill/SKILL.md"), "---\nname: solo-skill\ndescription: Solo.\n---\n");
    writeFileSync(join(repo, "plugins/claude-cmds/plugin.json"), JSON.stringify({ name: "claude-cmds" }));
    writeFileSync(join(repo, "plugins/claude-cmds/commands/run.md"), "# cmd");
    writeFileSync(join(repo, "plugins/claude-cmds/hooks/hooks.json"), "{}");
    writeFileSync(join(repo, "plugins/claude-cmds/skills/cmd-skill/SKILL.md"), "---\nname: cmd-skill\ndescription: Cmd.\n---\n");
    writeFileSync(join(repo, "plugins/rich-agy/plugin.json"), JSON.stringify({ name: "rich-agy" }));
    writeFileSync(join(repo, "plugins/rich-agy/rules/AGENTS.md"), "# rule");
    writeFileSync(join(repo, "plugins/rich-agy/skills/agy-skill/SKILL.md"), "---\nname: agy-skill\ndescription: Agy.\n---\n");
    writeFileSync(join(repo, "plugins/rich-codex/plugin.json"), JSON.stringify({ name: "rich-codex" }));
    writeFileSync(join(repo, "plugins/rich-codex/scripts/run.sh"), "#!/bin/sh\necho ok\n");
    writeFileSync(join(repo, "plugins/rich-codex/skills/cx-skill/SKILL.md"), "---\nname: cx-skill\ndescription: Cx.\n---\n");

    const discovered = discoverRepo(repo);
    const byName = new Map(discovered.plugins.map((p) => [p.name, p]));

    expect(byName.get("skill-only")?.hasAntigravityNonSkill).toBe(false);
    expect(byName.get("skill-only")?.hasCodexNonSkill).toBe(false);
    // commands/ and hooks/hooks.json are Claude-only natively (ignored by Antigravity native discovery)
    expect(byName.get("claude-cmds")?.hasClaudeNative).toBe(true);
    expect(byName.get("claude-cmds")?.hasAntigravityNonSkill).toBe(false);
    expect(byName.get("rich-agy")?.hasAntigravityNonSkill).toBe(true);
    expect(byName.get("rich-codex")?.hasCodexNonSkill).toBe(true);

    const config: SksyncConfig = {
      version: 1,
      harnesses: ["claude-code", "antigravity", "codex"],
      sources: [
        {
          alias: "mp",
          repo,
          nativePlugins: { claude: true, antigravity: true, codex: true },
        },
      ],
    };
    const resolved = resolveSources(config, [{ spec: config.sources[0]!, alias: "mp", discovered }]);
    expect(resolved.claudePlugins.map((p) => p.pluginName)).toEqual(["claude-cmds"]);
    expect(resolved.antigravityPlugins.map((p) => p.pluginName)).toEqual(["rich-agy"]);
    expect(resolved.codexPlugins.map((p) => p.pluginName)).toEqual(["claude-cmds", "rich-codex"]);
  });

  test("tracks separate Claude and Codex marketplace names when manifests differ", () => {
    const repo = makeTmp("sksync-dual-mp-");
    mkdirSync(join(repo, ".claude-plugin"), { recursive: true });
    mkdirSync(join(repo, ".agents/plugins"), { recursive: true });
    mkdirSync(join(repo, "plugins/shared/skills/helper"), { recursive: true });
    mkdirSync(join(repo, "plugins/shared/hooks"), { recursive: true });

    writeFileSync(
      join(repo, ".claude-plugin/marketplace.json"),
      JSON.stringify({
        name: "acme-claude-marketplace",
        plugins: [{ name: "shared", source: "./plugins/shared" }],
      }),
    );
    writeFileSync(
      join(repo, ".agents/plugins/marketplace.json"),
      JSON.stringify({
        name: "acme-codex-marketplace",
        plugins: [{ name: "shared", source: { source: "local", path: "./plugins/shared" } }],
      }),
    );
    writeFileSync(join(repo, "plugins/shared/plugin.json"), JSON.stringify({ name: "shared" }));
    writeFileSync(join(repo, "plugins/shared/hooks/hooks.json"), "{}");
    writeFileSync(
      join(repo, "plugins/shared/skills/helper/SKILL.md"),
      "---\nname: helper\ndescription: Helper.\n---\n",
    );

    const discovered = discoverRepo(repo);
    expect(discovered.claudeMarketplaceName).toBe("acme-claude-marketplace");
    expect(discovered.codexMarketplaceName).toBe("acme-codex-marketplace");

    const config: SksyncConfig = {
      version: 1,
      harnesses: ["claude-code", "codex"],
      sources: [
        { alias: "acme", repo, nativePlugins: { claude: true, codex: true } },
      ],
    };
    const resolved = resolveSources(config, [{ spec: config.sources[0]!, alias: "acme", discovered }]);
    expect(resolved.claudePlugins.map((p) => `${p.pluginName}@${p.marketplaceName}`)).toEqual([
      "shared@acme-claude-marketplace",
    ]);
    expect(resolved.codexPlugins.map((p) => `${p.pluginName}@${p.marketplaceName}`)).toEqual([
      "shared@acme-codex-marketplace",
    ]);
  });

  test("registers Antigravity plugins.json, auto-excludes plugin skills in skills.json, prunes removed plugins, and clears doctor warning", () => {
    const fakeHome = makeTmp("sksync-agy-np-");
    const pluginDir = join(fakeHome, "store/rich-agy");
    mkdirSync(join(pluginDir, "skills/agy-skill"), { recursive: true });
    mkdirSync(join(pluginDir, "rules"), { recursive: true });
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "rich-agy" }));
    writeFileSync(join(pluginDir, "rules/AGENTS.md"), "# rule");
    writeFileSync(join(pluginDir, "skills/agy-skill/SKILL.md"), "---\nname: agy-skill\ndescription: Agy.\n---\n");

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
    };
    const paths = resolvePaths(env);
    mkdirSync(paths.antigravityConfigDir, { recursive: true });
    mkdirSync(join(paths.canonicalSkillsDir, "agy-skill"), { recursive: true });
    mkdirSync(join(paths.canonicalSkillsDir, "other-skill"), { recursive: true });
    writeFileSync(join(paths.canonicalSkillsDir, "agy-skill/SKILL.md"), "---\nname: agy-skill\ndescription: Agy.\n---\n");
    writeFileSync(join(paths.canonicalSkillsDir, "other-skill/SKILL.md"), "---\nname: other-skill\ndescription: Other.\n---\n");

    const pluginsJsonPath = join(paths.antigravityConfigDir, "plugins.json");
    const skillsJsonPath = join(paths.antigravityConfigDir, "skills.json");
    writeFileSync(
      pluginsJsonPath,
      JSON.stringify({ inherits: [{ path: "/team/plugins.json" }], entries: [{ path: "/user/custom-plugin" }] }),
    );
    writeFileSync(skillsJsonPath, JSON.stringify({ entries: [{ path: paths.canonicalSkillsDir }] }));

    const state: SksyncState = { version: 1, canonicalLinks: {}, harnessLinks: {} };

    // Sync with rich-agy plugin active -> registers plugins.json & excludes "agy-skill" from skills.json
    projectToHarnesses({
      harnesses: ["antigravity"],
      paths,
      managedSkillNames: new Set(["agy-skill", "other-skill"]),
      includeExternalSkills: true,
      claudePlugins: [],
      antigravityPlugins: [
        { marketplaceName: "mp", pluginName: "rich-agy", dirPath: pluginDir, skillNames: ["agy-skill"] },
      ],
      state,
      dryRun: false,
      env,
    });

    const pluginsAfter = JSON.parse(readFileSync(pluginsJsonPath, "utf8")) as {
      inherits: Array<{ path: string }>;
      entries: Array<{ path: string }>;
    };
    expect(pluginsAfter.inherits).toEqual([{ path: "/team/plugins.json" }]);
    expect(pluginsAfter.entries.map((e) => e.path)).toEqual(["/user/custom-plugin", pluginDir]);

    const skillsAfter = JSON.parse(readFileSync(skillsJsonPath, "utf8")) as {
      entries: Array<{ path: string; exclude?: string[] }>;
    };
    expect(skillsAfter.entries).toEqual([
      { path: paths.canonicalSkillsDir, exclude: ["agy-skill"] },
    ]);

    // Doctor reports zero duplicates because skills.json excludes agy-skill
    const cleanDoc = runDoctor(paths, env);
    expect(cleanDoc.issues.some((i) => i.code === "ANTIGRAVITY_PLUGIN_DUPLICATE")).toBe(false);

    // Manually drop exclude -> doctor catches ANTIGRAVITY_PLUGIN_DUPLICATE
    writeFileSync(skillsJsonPath, JSON.stringify({ entries: [{ path: paths.canonicalSkillsDir }] }));
    const dupDoc = runDoctor(paths, env);
    expect(dupDoc.issues.some((i) => i.code === "ANTIGRAVITY_PLUGIN_DUPLICATE")).toBe(true);

    // Re-sync with zero Antigravity plugins -> prunes rich-agy (keeps user plugin!) and clears exclude
    projectToHarnesses({
      harnesses: ["antigravity"],
      paths,
      managedSkillNames: new Set(["agy-skill", "other-skill"]),
      includeExternalSkills: true,
      claudePlugins: [],
      antigravityPlugins: [],
      state,
      dryRun: false,
      env,
    });
    const prunedPlugins = JSON.parse(readFileSync(pluginsJsonPath, "utf8")) as {
      entries: Array<{ path: string }>;
    };
    expect(prunedPlugins.entries.map((e) => e.path)).toEqual(["/user/custom-plugin"]);

    const clearedSkills = JSON.parse(readFileSync(skillsJsonPath, "utf8")) as {
      entries: Array<{ path: string; exclude?: string[] }>;
    };
    expect(clearedSkills.entries).toEqual([{ path: paths.canonicalSkillsDir }]);
    expect(existsSync(pluginsJsonPath)).toBe(true);
  });
});
