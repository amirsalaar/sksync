import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectToHarnesses } from "../src/harnesses";
import { resolvePaths } from "../src/paths";
import type { SksyncState } from "../src/types";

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

describe("plugin sync short-circuiting", () => {
  test("skips claude and codex CLI calls when plugins are already installed and enabled, and respects offline", () => {
    const sandbox = makeTmp("sksync-skip-");
    const fakeHome = join(sandbox, "home");
    const mockBin = join(sandbox, "bin");
    const callLog = join(sandbox, "calls.log");
    mkdirSync(mockBin, { recursive: true });

    // Record every invocation of claude/codex CLI
    for (const cli of ["claude", "codex"]) {
      const binPath = join(mockBin, cli);
      writeFileSync(
        binPath,
        `#!/bin/sh\necho "${cli} $*" >> "${callLog}"\nif [ "$2" = "list" ]; then echo "[]"; fi\nexit 0\n`,
      );
      chmodSync(binPath, 0o755);
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
      PATH: `${mockBin}:/usr/bin:/bin`,
    };
    const paths = resolvePaths(env);

    // Seed Claude: marketplace registered + plugin installed & enabled
    const claudeInstallPath = join(paths.claudeDir, "plugins/cache/acme/dev-pack/1.0.0");
    mkdirSync(claudeInstallPath, { recursive: true });
    writeFileSync(join(paths.claudeDir, "plugins/known_marketplaces.json"), JSON.stringify({ acme: {} }));
    writeFileSync(
      join(paths.claudeDir, "plugins/installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { "dev-pack@acme": [{ installPath: claudeInstallPath }] },
      }),
    );
    writeFileSync(
      join(paths.claudeDir, "settings.json"),
      JSON.stringify({ enabledPlugins: { "dev-pack@acme": true } }),
    );

    // Seed Codex: marketplace registered + plugin enabled + cache dir exists
    const codexCacheDir = join(paths.codexDir, "plugins/cache/acme/rich-cx");
    mkdirSync(codexCacheDir, { recursive: true });
    writeFileSync(
      join(paths.codexDir, "config.toml"),
      `[marketplaces.acme]\nsource = "acme/mp"\n\n[plugins."rich-cx@acme"]\nenabled = true\n`,
    );

    const state: SksyncState = { version: 1, canonicalLinks: {}, harnessLinks: {} };

    // 1. Both already installed -> zero install/marketplace CLI calls!
    const res1 = projectToHarnesses({
      harnesses: ["claude-code", "codex"],
      paths,
      managedSkillNames: new Set(),
      includeExternalSkills: false,
      claudePlugins: [
        { marketplaceName: "acme", marketplaceSource: "acme/mp", pluginName: "dev-pack", skillNames: [] },
      ],
      codexPlugins: [
        {
          marketplaceName: "acme",
          marketplaceSource: "acme/mp",
          pluginName: "rich-cx",
          skillNames: [],
          hasNonSkill: true,
        },
      ],
      state,
      dryRun: false,
      env,
    });

    const logged1 = existsSync(callLog) ? readFileSync(callLog, "utf8") : "";
    expect(logged1).not.toContain("marketplace add");
    expect(logged1).not.toContain("plugin install");
    expect(logged1).not.toContain("plugin add");
    expect(res1.find((r) => r.harness === "claude-code")?.notes.join("\n")).toContain(
      "already installed",
    );
    expect(res1.find((r) => r.harness === "codex")?.notes.join("\n")).toContain(
      "already installed",
    );

    // 2. Missing plugins with offline=true -> skipped cleanly with zero CLI calls
    const res2 = projectToHarnesses({
      harnesses: ["claude-code", "codex"],
      paths,
      managedSkillNames: new Set(),
      includeExternalSkills: false,
      claudePlugins: [
        { marketplaceName: "acme", marketplaceSource: "acme/mp", pluginName: "new-pack", skillNames: [] },
      ],
      codexPlugins: [
        {
          marketplaceName: "acme",
          marketplaceSource: "acme/mp",
          pluginName: "new-cx",
          skillNames: [],
          hasNonSkill: true,
        },
      ],
      state,
      dryRun: false,
      offline: true,
      env,
    });
    const logged2 = existsSync(callLog) ? readFileSync(callLog, "utf8") : "";
    expect(logged2).not.toContain("plugin install");
    expect(logged2).not.toContain("plugin add");
    expect(res2.find((r) => r.harness === "claude-code")?.notes.join("\n")).toContain("offline:");
    expect(res2.find((r) => r.harness === "codex")?.notes.join("\n")).toContain("offline:");
  });

  test("falls back to symlinking skills in ~/.claude/skills when claude plugin install fails", () => {
    const sandbox = makeTmp("sksync-claude-fail-");
    const fakeHome = join(sandbox, "home");
    const mockBin = join(sandbox, "bin");
    mkdirSync(mockBin, { recursive: true });

    // Mock claude CLI: `plugin list` returns [], `plugin install` exits non-zero
    const claudeBin = join(mockBin, "claude");
    writeFileSync(
      claudeBin,
      `#!/bin/sh\nif [ "$2" = "list" ]; then echo "[]"; exit 0; fi\nexit 1\n`,
    );
    chmodSync(claudeBin, 0o755);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
      PATH: `${mockBin}:/usr/bin:/bin`,
    };
    const paths = resolvePaths(env);
    mkdirSync(join(paths.canonicalSkillsDir, "fallback-skill"), { recursive: true });
    writeFileSync(
      join(paths.canonicalSkillsDir, "fallback-skill/SKILL.md"),
      "---\nname: fallback-skill\ndescription: Fallback.\n---\n",
    );

    const state: SksyncState = { version: 1, canonicalLinks: {}, harnessLinks: {} };
    const results = projectToHarnesses({
      harnesses: ["claude-code"],
      paths,
      managedSkillNames: new Set(["fallback-skill"]),
      includeExternalSkills: false,
      claudePlugins: [
        {
          marketplaceName: "acme",
          marketplaceSource: "acme/mp",
          pluginName: "broken-pack",
          skillNames: ["fallback-skill"],
        },
      ],
      state,
      dryRun: false,
      env,
    });

    const notes = results[0]?.notes.join("\n") ?? "";
    expect(notes).toContain("warning: failed to install Claude plugin");
    expect(notes).not.toContain("auto-skipped");
    // Crucial: skill falls back to symlink in ~/.claude/skills instead of disappearing!
    expect(existsSync(join(paths.claudeSkillsDir, "fallback-skill/SKILL.md"))).toBe(true);
  });
});
