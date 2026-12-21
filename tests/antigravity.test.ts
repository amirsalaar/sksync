import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor } from "../src/doctor";
import {
  detectInstalledHarnesses,
  PROJECT_HARNESS_CAPABILITIES,
  projectToHarnesses,
} from "../src/harnesses";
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

describe("antigravity harness", () => {
  test("detects antigravity, merges ~/.gemini/config/skills.json idempotently, and clears doctor warning", () => {
    const fakeHome = makeTmp("sksync-agy-");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
    };
    const paths = resolvePaths(env);
    mkdirSync(paths.antigravityDir, { recursive: true });
    mkdirSync(paths.antigravityConfigDir, { recursive: true });
    mkdirSync(paths.canonicalSkillsDir, { recursive: true });

    const existingSkillsJson = {
      inherits: [{ path: "/shared/team-skills.json" }],
      entries: [{ path: "~/custom-skills", exclude: ["wip"] }],
    };
    const skillsJsonPath = join(paths.antigravityConfigDir, "skills.json");
    writeFileSync(skillsJsonPath, JSON.stringify(existingSkillsJson, null, 2), "utf8");

    expect(detectInstalledHarnesses(paths, env)).toContain("antigravity");
    expect(PROJECT_HARNESS_CAPABILITIES.antigravity).toEqual({
      supportsProject: true,
      readsAgentsSkillsNatively: true,
    });

    // Doctor warns before sync
    const beforeDoctor = runDoctor(paths, env);
    expect(
      beforeDoctor.issues.some((i) => i.code === "ANTIGRAVITY_MISSING_SKILLS_ENTRY"),
    ).toBe(true);

    const state: SksyncState = { version: 1, canonicalLinks: {}, harnessLinks: {} };

    // Dry-run does not modify skills.json
    const dryResults = projectToHarnesses({
      harnesses: ["antigravity"],
      paths,
      managedSkillNames: new Set(),
      includeExternalSkills: true,
      claudePlugins: [],
      state,
      dryRun: true,
      env,
    });
    expect(dryResults[0]?.status).toBe("synced");
    expect(dryResults[0]?.notes[0]).toContain("[dry-run]");
    expect(readFileSync(skillsJsonPath, "utf8")).not.toContain(paths.canonicalSkillsDir);

    // Real sync preserves inherits + existing entries and appends canonicalSkillsDir
    projectToHarnesses({
      harnesses: ["antigravity"],
      paths,
      managedSkillNames: new Set(),
      includeExternalSkills: true,
      claudePlugins: [],
      state,
      dryRun: false,
      env,
    });
    const updated = JSON.parse(readFileSync(skillsJsonPath, "utf8")) as {
      inherits: Array<{ path: string }>;
      entries: Array<{ path: string; exclude?: string[] }>;
    };
    expect(updated.inherits).toEqual([{ path: "/shared/team-skills.json" }]);
    expect(updated.entries).toEqual([
      { path: "~/custom-skills", exclude: ["wip"] },
      { path: paths.canonicalSkillsDir },
    ]);

    // Second sync is idempotent (no duplicate entry)
    projectToHarnesses({
      harnesses: ["antigravity"],
      paths,
      managedSkillNames: new Set(),
      includeExternalSkills: true,
      claudePlugins: [],
      state,
      dryRun: false,
      env,
    });
    const afterSecond = JSON.parse(readFileSync(skillsJsonPath, "utf8")) as {
      entries: Array<{ path: string }>;
    };
    expect(afterSecond.entries).toHaveLength(2);

    // Doctor warning clears once configured
    const afterDoctor = runDoctor(paths, env);
    expect(
      afterDoctor.issues.some((i) => i.code === "ANTIGRAVITY_MISSING_SKILLS_ENTRY"),
    ).toBe(false);
    expect(existsSync(skillsJsonPath)).toBe(true);
  });
});
