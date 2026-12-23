import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor } from "../src/doctor";
import {
  detectInstalledHarnesses,
  PROJECT_HARNESS_CAPABILITIES,
  projectToHarnesses,
  projectToProjectHarnesses,
} from "../src/harnesses";
import { resolvePaths, resolveProjectPaths } from "../src/paths";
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

describe("github-copilot harness", () => {
  test("detects ~/.copilot, reads ~/.agents/skills and .agents/skills natively, and catches broken links + plugin duplicates in doctor", () => {
    const sandbox = makeTmp("sksync-copilot-");
    const fakeHome = join(sandbox, "home");
    const projRoot = join(sandbox, "proj");
    mkdirSync(projRoot, { recursive: true });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      COPILOT_HOME: undefined,
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
      PATH: "/usr/bin:/bin",
    };
    const paths = resolvePaths(env);
    mkdirSync(paths.copilotSkillsDir, { recursive: true });
    mkdirSync(join(paths.canonicalSkillsDir, "dup-skill"), { recursive: true });
    writeFileSync(
      join(paths.canonicalSkillsDir, "dup-skill/SKILL.md"),
      "---\nname: dup-skill\ndescription: Dup.\n---\n",
    );

    // Detection & capabilities
    expect(detectInstalledHarnesses(paths, env)).toContain("github-copilot");
    expect(PROJECT_HARNESS_CAPABILITIES["github-copilot"]).toEqual({
      supportsProject: true,
      readsAgentsSkillsNatively: true,
    });

    // Global & project sync treat github-copilot as native (no duplicate symlinks created)
    const state: SksyncState = { version: 1, canonicalLinks: {}, harnessLinks: {} };
    const globalRes = projectToHarnesses({
      harnesses: ["github-copilot"],
      paths,
      managedSkillNames: new Set(["dup-skill"]),
      includeExternalSkills: true,
      claudePlugins: [],
      state,
      dryRun: false,
      env,
    });
    expect(globalRes[0]?.status).toBe("native");
    expect(existsSync(join(paths.copilotSkillsDir, "dup-skill"))).toBe(false);

    const projPaths = resolveProjectPaths(projRoot);
    const projRes = projectToProjectHarnesses({
      harnesses: ["github-copilot"],
      globalPaths: paths,
      projectPaths: projPaths,
      managedSkillNames: new Set(["dup-skill"]),
      claudePlugins: [],
      state,
      dryRun: false,
      env,
    });
    expect(projRes.results[0]?.status).toBe("native");
    expect(existsSync(join(projRoot, ".github/skills"))).toBe(false);

    // Doctor catches broken symlink in ~/.copilot/skills AND COPILOT_PLUGIN_DUPLICATE
    symlinkSync(join(sandbox, "missing-target"), join(paths.copilotSkillsDir, "dead-link"));
    const plSkillDir = join(paths.copilotDir, "installed-plugins/acme-mp/acme-pack/skills/dup-skill");
    mkdirSync(plSkillDir, { recursive: true });
    writeFileSync(join(plSkillDir, "SKILL.md"), "---\nname: dup-skill\ndescription: Dup.\n---\n");

    const doc = runDoctor(paths, env);
    expect(doc.issues.some((i) => i.harness === "github-copilot" && i.code === "BROKEN_SYMLINK")).toBe(true);
    expect(doc.issues.some((i) => i.harness === "github-copilot" && i.code === "COPILOT_PLUGIN_DUPLICATE")).toBe(true);
  });
});
