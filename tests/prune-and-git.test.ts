import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materializeSource, pruneStoreCache } from "../src/git";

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

function createBareRepo(base: string): string {
  const work = join(base, "work");
  const bare = join(base, "remote.git");
  mkdirSync(join(work, "skills/a"), { recursive: true });
  mkdirSync(join(work, "skills/b"), { recursive: true });
  writeFileSync(join(work, "skills/a/SKILL.md"), "---\nname: a\ndescription: A.\n---\n");
  writeFileSync(join(work, "skills/b/SKILL.md"), "---\nname: b\ndescription: B.\n---\n");
  execFileSync("git", ["init", "-b", "main"], { cwd: work, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: work, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: work, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: work, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: work, stdio: "ignore" });
  execFileSync("git", ["clone", "--bare", work, bare], { stdio: "ignore" });
  return bare;
}

describe("git cache, sparse worktrees, and prune", () => {
  test("fresh pinned clone with update=true does not crash on FETCH_HEAD and isolates sparsePaths worktrees", () => {
    const sandbox = makeTmp("sksync-git-");
    const bare = createBareRepo(sandbox);
    const reposDir = join(sandbox, "repos");
    const checkoutsDir = join(sandbox, "checkouts");

    // 1. Fresh clone in project mode with update=true (previously crashed on FETCH_HEAD)
    const full = materializeSource(
      { alias: "r", repo: bare },
      {
        reposDir,
        checkoutsDir,
        homeDir: sandbox,
        update: true,
        offline: false,
        frozenLockfile: false,
        pinCheckout: true,
        dryRun: false,
      },
    );
    expect(existsSync(join(full.localPath, "skills/a/SKILL.md"))).toBe(true);
    expect(existsSync(join(full.localPath, "skills/b/SKILL.md"))).toBe(true);

    // 2. Same repo + same commit with sparsePaths=["skills/a"] gets a distinct checkout dir
    const sparse = materializeSource(
      { alias: "r", repo: bare, sparsePaths: ["skills/a"] },
      {
        reposDir,
        checkoutsDir,
        homeDir: sandbox,
        update: false,
        offline: false,
        frozenLockfile: false,
        pinCheckout: true,
        dryRun: false,
        existingLock: full.lockEntry,
      },
    );
    expect(sparse.localPath).not.toBe(full.localPath);
    expect(existsSync(join(sparse.localPath, "skills/a/SKILL.md"))).toBe(true);
    expect(existsSync(join(sparse.localPath, "skills/b/SKILL.md"))).toBe(false);

    // 3. pruneStoreCache keeps sparse + its owning repo, removes unreferenced full worktree
    const dry = pruneStoreCache({
      reposDir,
      checkoutsDir,
      keepLocalPaths: new Set([sparse.localPath]),
      dryRun: true,
    });
    expect(dry.removedCheckouts).toEqual([full.localPath]);
    expect(dry.removedRepos).toEqual([]);
    expect(existsSync(full.localPath)).toBe(true);

    const real = pruneStoreCache({
      reposDir,
      checkoutsDir,
      keepLocalPaths: new Set([sparse.localPath]),
      dryRun: false,
    });
    expect(real.removedCheckouts).toEqual([full.localPath]);
    expect(existsSync(full.localPath)).toBe(false);
    expect(existsSync(sparse.localPath)).toBe(true);
    expect(real.reclaimedBytes).toBeGreaterThan(0);

    // 4. Prune with empty keep set removes both sparse checkout and orphan repo
    const all = pruneStoreCache({
      reposDir,
      checkoutsDir,
      keepLocalPaths: new Set(),
      dryRun: false,
    });
    expect(all.removedCheckouts).toHaveLength(1);
    expect(all.removedRepos).toHaveLength(1);
    expect(existsSync(sparse.localPath)).toBe(false);
  });
});
