import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { main } from "../src/cli";
import { runDoctor } from "../src/doctor";
import { resolvePaths } from "../src/paths";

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

function createBareSkillRepo(workDir: string, bareDir: string, skillName: string, body: string): void {
  mkdirSync(join(workDir, "skills", skillName), { recursive: true });
  writeFileSync(
    join(workDir, "skills", skillName, "SKILL.md"),
    `---\nname: ${skillName}\ndescription: Remote ${skillName} skill.\n---\n${body}\n`,
  );
  execFileSync("git", ["init", "-b", "main"], { cwd: workDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: workDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: workDir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: workDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: workDir, stdio: "ignore" });
  execFileSync("git", ["clone", "--bare", workDir, bareDir], { stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", bareDir], { cwd: workDir, stdio: "ignore" });
}

describe("sksync end-to-end (isolated HOME + real bare git remote + mocks)", () => {
  test("clones remote repo once, symlinks into ~/.agents/skills, dedupes Claude plugin skills, updates Hermes, prunes on remove", async () => {
    const sandbox = makeTmp("sksync-e2e-");
    const fakeHome = join(sandbox, "home");
    const mockBin = join(sandbox, "bin");
    const workRepo = join(sandbox, "work-repo");
    const bareRepo = join(sandbox, "remote-skills.git");
    const projectDir = join(sandbox, "my-project");

    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(mockBin, { recursive: true });
    mkdirSync(projectDir, { recursive: true });
    createBareSkillRepo(workRepo, bareRepo, "alpha-skill", "# v1");

    // Pre-create an unmanaged external skill (like @bufferapp/cli or posthog-cli) that must survive sync
    mkdirSync(join(fakeHome, ".agents/skills/external-tool"), { recursive: true });
    writeFileSync(
      join(fakeHome, ".agents/skills/external-tool/SKILL.md"),
      "---\nname: external-tool\ndescription: Installed externally.\n---\n",
    );

    // Pre-create an enabled Claude plugin that ALREADY provides "plugin-owned"
    const claudePluginDir = join(fakeHome, ".claude/plugins/cache/acme/core/1.0.0");
    mkdirSync(join(claudePluginDir, "skills/plugin-owned"), { recursive: true });
    writeFileSync(
      join(claudePluginDir, "skills/plugin-owned/SKILL.md"),
      "---\nname: plugin-owned\ndescription: Owned by Claude plugin.\n---\n",
    );
    writeFileSync(
      join(fakeHome, ".claude/settings.json"),
      JSON.stringify({ enabledPlugins: { "core@acme": true } }, null, 2),
    );
    writeFileSync(
      join(fakeHome, ".claude/plugins/installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { "core@acme": [{ scope: "user", installPath: claudePluginDir, version: "1.0.0" }] },
      }),
    );

    // Also place plugin-owned inside ~/.agents/skills so Claude adapter must skip symlinking it!
    mkdirSync(join(fakeHome, ".agents/skills/plugin-owned"), { recursive: true });
    writeFileSync(
      join(fakeHome, ".agents/skills/plugin-owned/SKILL.md"),
      "---\nname: plugin-owned\ndescription: Canonical copy for Codex/Pi/Hermes.\n---\n",
    );

    // Mock hermes CLI & claude CLI
    const mockLog = join(sandbox, "mock.log");
    writeFileSync(
      join(mockBin, "hermes"),
      `#!/usr/bin/env bash
if [[ "$1" == config && "$2" == get ]]; then
  if [[ -f "$HOME/.hermes/ext_set" ]]; then
    printf '["%s/.agents/skills"]\\n' "$HOME"
  else
    printf '[]\\n'
  fi
elif [[ "$1" == config && "$2" == set ]]; then
  mkdir -p "$HOME/.hermes"
  touch "$HOME/.hermes/ext_set"
  printf 'hermes %s\\n' "$*" >> "${mockLog}"
fi
`,
    );
    chmodSync(join(mockBin, "hermes"), 0o755);

    writeFileSync(
      join(mockBin, "claude"),
      `#!/usr/bin/env bash
if [[ "$1" == plugin && "$2" == list && "$3" == --json ]]; then
  printf '[]\\n'
fi
printf 'claude %s\\n' "$*" >> "${mockLog}"
`,
    );
    chmodSync(join(mockBin, "claude"), 0o755);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
      PATH: `${mockBin}:${process.env.PATH ?? ""}`,
    };

    // 1. Init with all key harnesses (must default to empty tags: [] with zero hardcoded names)
    expect(await main(["init", "--harnesses", "codex,claude-code,pi,hermes,cursor"], env, projectDir)).toBe(0);
    const initialized = JSON.parse(
      readFileSync(join(fakeHome, ".config/sksync/config.json"), "utf8"),
    ) as { tags?: string[] };
    expect(initialized.tags).toEqual([]);

    // 2. Dry-run add must not mutate ~/.agents/skills
    expect(await main(["add", bareRepo, "--alias", "remote", "--dry-run"], env, projectDir)).toBe(0);
    expect(existsSync(join(fakeHome, ".agents/skills/alpha-skill"))).toBe(false);

    // 3. Real add + sync
    expect(await main(["add", bareRepo, "--alias", "remote"], env, projectDir)).toBe(0);

    const canonicalAlpha = join(fakeHome, ".agents/skills/alpha-skill");
    expect(lstatSync(canonicalAlpha).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(canonicalAlpha, "SKILL.md"), "utf8")).toContain("# v1");

    // External skill preserved and projected to Claude + Cursor
    expect(existsSync(join(fakeHome, ".agents/skills/external-tool/SKILL.md"))).toBe(true);
    expect(lstatSync(join(fakeHome, ".claude/skills/alpha-skill")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(fakeHome, ".claude/skills/external-tool")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(fakeHome, ".cursor/skills/alpha-skill")).isSymbolicLink()).toBe(true);

    // Claude deduplication: plugin-owned MUST NOT be symlinked into ~/.claude/skills
    expect(existsSync(join(fakeHome, ".claude/skills/plugin-owned"))).toBe(false);

    // Hermes configured once cleanly
    expect(readFileSync(mockLog, "utf8")).toContain("hermes config set skills.external_dirs");

    // 4. Push v2 to bare remote and run `sksync update`
    writeFileSync(
      join(workRepo, "skills/alpha-skill/SKILL.md"),
      "---\nname: alpha-skill\ndescription: Remote alpha-skill skill.\n---\n# v2\n",
    );
    execFileSync("git", ["commit", "-am", "v2"], { cwd: workRepo, stdio: "ignore" });
    execFileSync("git", ["push", "origin", "main"], { cwd: workRepo, stdio: "ignore" });

    expect(await main(["update"], env, projectDir)).toBe(0);
    expect(readFileSync(join(canonicalAlpha, "SKILL.md"), "utf8")).toContain("# v2");

    // 5. Doctor passes with zero errors and zero Claude plugin duplicates
    const report = runDoctor(resolvePaths(env), env);
    expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(report.issues.filter((i) => i.code === "CLAUDE_PLUGIN_DUPLICATE")).toEqual([]);

    // 6. Remove source -> prunes managed symlinks in ~/.agents/skills, ~/.claude/skills, ~/.cursor/skills, keeps external-tool
    expect(await main(["remove", "remote"], env, projectDir)).toBe(0);
    expect(existsSync(canonicalAlpha)).toBe(false);
    expect(existsSync(join(fakeHome, ".claude/skills/alpha-skill"))).toBe(false);
    expect(existsSync(join(fakeHome, ".cursor/skills/alpha-skill"))).toBe(false);
    expect(existsSync(join(fakeHome, ".agents/skills/external-tool/SKILL.md"))).toBe(true);
    const lockAfterRemove = JSON.parse(
      readFileSync(join(fakeHome, ".config/sksync/sksync.lock.json"), "utf8"),
    ) as { sources: Record<string, unknown> };
    expect(lockAfterRemove.sources.remote).toBeUndefined();
    expect(resolve(readlinkSync(join(fakeHome, ".claude/skills/external-tool")))).toBe(
      resolve(join(fakeHome, ".agents/skills/external-tool")),
    );
  });

  test("sparsePaths checks out only requested subdirectories for large monorepos", async () => {
    const sandbox = makeTmp("sksync-sparse-");
    const fakeHome = join(sandbox, "home");
    const workRepo = join(sandbox, "mono");
    const bareRepo = join(sandbox, "mono.git");
    const projectDir = join(sandbox, "proj");
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(join(workRepo, "skills/kept-skill"), { recursive: true });
    mkdirSync(join(workRepo, "packages/huge"), { recursive: true });
    writeFileSync(
      join(workRepo, "skills/kept-skill/SKILL.md"),
      "---\nname: kept-skill\ndescription: Sparse skill.\n---\n# Kept\n",
    );
    writeFileSync(join(workRepo, "packages/huge/blob.txt"), "exclude me");
    execFileSync("git", ["init", "-b", "main"], { cwd: workRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: workRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: workRepo, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: workRepo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: workRepo, stdio: "ignore" });
    execFileSync("git", ["clone", "--bare", workRepo, bareRepo], { stdio: "ignore" });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
    };
    expect(await main(["init", "--harnesses", "codex"], env, projectDir)).toBe(0);
    expect(
      await main(["add", bareRepo, "--alias", "mono", "--sparse", "skills/kept-skill", "--skill", "kept-skill"], env, projectDir),
    ).toBe(0);

    const canonical = join(fakeHome, ".agents/skills/kept-skill");
    expect(lstatSync(canonical).isSymbolicLink()).toBe(true);
    const repoStorePath = resolve(canonical, "../..");
    expect(existsSync(join(repoStorePath, "packages/huge/blob.txt"))).toBe(false);
  });
});
