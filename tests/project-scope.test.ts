import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function initGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(["init", "-b", "main"], dir);
  git(["config", "user.email", "test@example.com"], dir);
  git(["config", "user.name", "Test"], dir);
}

describe("project-local scope (-p) and immutable SHA pinning", () => {
  test("isolates two projects on different commit SHAs, writes relative symlinks + managed .gitignore, skips hermes/opencode duplicates, detects global dup in doctor, and prunes even if state is wiped", async () => {
    const sandbox = makeTmp("sksync-proj-");
    const fakeHome = join(sandbox, "home");
    const workRemote = join(sandbox, "work-remote");
    const bareRemote = join(sandbox, "remote.git");
    const projA = join(sandbox, "proj-a");
    const projB = join(sandbox, "proj-b");
    mkdirSync(fakeHome, { recursive: true });

    // Create remote skill repo with v1 commit
    initGitRepo(workRemote);
    mkdirSync(join(workRemote, "skills/shared-skill"), { recursive: true });
    writeFileSync(
      join(workRemote, "skills/shared-skill/SKILL.md"),
      "---\nname: shared-skill\ndescription: Shared skill v1.\n---\n# VERSION_1\n",
    );
    git(["add", "."], workRemote);
    git(["commit", "-m", "v1"], workRemote);
    git(["clone", "--bare", workRemote, bareRemote], sandbox);
    git(["remote", "add", "origin", bareRemote], workRemote);

    // Initialize two consumer git repos; add a repo-authored skill inside projA
    initGitRepo(projA);
    mkdirSync(join(projA, ".agents/skills/hand-authored"), { recursive: true });
    writeFileSync(
      join(projA, ".agents/skills/hand-authored/SKILL.md"),
      "---\nname: hand-authored\ndescription: Hand-authored repo skill.\n---\n",
    );
    initGitRepo(projB);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
    };

    // 1. Non-TTY mutating command inside a Git repo with no scope flag MUST fail clearly
    await expect(main(["add", bareRemote], env, projA)).rejects.toThrow(/Pass -p\/--project or -g\/--global/);

    // 2. Install into projA at v1 (must work from a nested subdir via git rev-parse --show-toplevel!)
    const projASub = join(projA, "src/nested");
    mkdirSync(projASub, { recursive: true });
    expect(
      await main(
        ["init", "-p", "--harnesses", "codex,claude-code,pi,opencode,hermes,cursor"],
        env,
        projASub,
      ),
    ).toBe(0);
    expect(await main(["add", "-p", bareRemote, "--alias", "remote"], env, projASub)).toBe(0);

    const linkA = join(projA, ".agents/skills/shared-skill");
    expect(lstatSync(linkA).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(linkA, "SKILL.md"), "utf8")).toContain("VERSION_1");

    // Relative portable symlinks for Claude Code & Cursor; NO .hermes/skills or .opencode/skills
    expect(readlinkSync(join(projA, ".claude/skills/shared-skill"))).toBe(
      "../../.agents/skills/shared-skill",
    );
    expect(readlinkSync(join(projA, ".cursor/skills/shared-skill"))).toBe(
      "../../.agents/skills/shared-skill",
    );
    expect(existsSync(join(projA, ".hermes"))).toBe(false);
    expect(existsSync(join(projA, ".config/opencode"))).toBe(false);

    // Managed .gitignore ignores ONLY managed entries, keeping hand-authored skill untouched
    const gitignore = readFileSync(join(projA, ".gitignore"), "utf8");
    expect(gitignore).toContain("# sksync-managed:start");
    expect(gitignore).toContain(".agents/skills/shared-skill");
    expect(gitignore).toContain(".claude/skills/shared-skill");
    expect(gitignore).toContain(".sksync.state.json");
    expect(gitignore).not.toContain("hand-authored");

    // 3. Push v2 to bare remote and install into projB (must NOT mutate projA's v1 checkout!)
    writeFileSync(
      join(workRemote, "skills/shared-skill/SKILL.md"),
      "---\nname: shared-skill\ndescription: Shared skill v2.\n---\n# VERSION_2\n",
    );
    git(["commit", "-am", "v2"], workRemote);
    git(["push", "origin", "main"], workRemote);

    expect(await main(["init", "-p", "--harnesses", "codex,claude-code"], env, projB)).toBe(0);
    expect(await main(["add", "-p", bareRemote, "--alias", "remote"], env, projB)).toBe(0);

    // Re-run projB sync with update so it picks up v2, while projA stays pinned to v1!
    expect(await main(["update", "-p"], env, projB)).toBe(0);
    expect(readFileSync(join(projB, ".agents/skills/shared-skill/SKILL.md"), "utf8")).toContain(
      "VERSION_2",
    );
    expect(readFileSync(join(linkA, "SKILL.md"), "utf8")).toContain("VERSION_1");

    // 4. Doctor flags PROJECT_GLOBAL_DUPLICATE when the same skill also lives in global ~/.agents/skills
    mkdirSync(join(fakeHome, ".agents/skills/shared-skill"), { recursive: true });
    writeFileSync(
      join(fakeHome, ".agents/skills/shared-skill/SKILL.md"),
      "---\nname: shared-skill\ndescription: Global copy.\n---\n",
    );
    const report = runDoctor(resolvePaths(env), env, projA);
    expect(report.issues.some((i) => i.code === "PROJECT_GLOBAL_DUPLICATE")).toBe(true);

    // 5. Resilient fallback: wipe .sksync.state.json and remove source -> managed symlink is pruned, hand-authored survives
    unlinkSync(join(projA, ".sksync.state.json"));
    expect(await main(["remove", "-p", "remote"], env, projA)).toBe(0);
    expect(existsSync(linkA)).toBe(false);
    expect(existsSync(join(projA, ".agents/skills/hand-authored/SKILL.md"))).toBe(true);
  });
});
