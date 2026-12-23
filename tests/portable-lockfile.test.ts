import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLockfile, saveLockfile } from "../src/config";
import { runDoctor } from "../src/doctor";
import {
  collectLockKeepPaths,
  normalizeRepo,
  pruneStoreCache,
  resolveLockLocalPath,
} from "../src/git";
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

describe("portable v2 lockfile", () => {
  test("reads v1 lockfiles and writes deterministic v2 without localPath or updatedAt", () => {
    const dir = makeTmp("sksync-v2-");
    const lockPath = join(dir, "sksync.lock.json");

    writeFileSync(
      lockPath,
      JSON.stringify({
        version: 1,
        sources: {
          zeta: {
            repo: "owner/zeta",
            url: "https://github.com/owner/zeta.git",
            commit: "1111111111111111111111111111111111111111",
            localPath: "/Users/alice/.local/share/sksync/repos/github.com/owner/zeta",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          alpha: {
            repo: "owner/alpha",
            url: "https://github.com/owner/alpha.git",
            commit: "2222222222222222222222222222222222222222",
            sparsePaths: ["skills\\b/", "/skills/a", "skills/a"],
            localPath: "/home/bob/.local/share/sksync/repos/github.com/owner/alpha",
            updatedAt: "2026-02-02T00:00:00.000Z",
          },
        },
      }),
      "utf8",
    );

    const loaded = loadLockfile(lockPath);
    expect(loaded.version).toBe(1);
    saveLockfile(lockPath, loaded);

    const raw = readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as {
      version: number;
      sources: Record<string, Record<string, unknown>>;
    };
    expect(parsed.version).toBe(2);
    expect(Object.keys(parsed.sources)).toEqual(["alpha", "zeta"]);
    expect(parsed.sources.alpha?.sparsePaths).toEqual(["skills/a", "skills/b"]);
    expect(parsed.sources.alpha?.localPath).toBeUndefined();
    expect(parsed.sources.alpha?.updatedAt).toBeUndefined();
    expect(raw).not.toContain("/Users/");
    expect(raw).not.toContain("/home/");
  });

  test("normalizes cacheKey to POSIX and enforces containment in resolveLockLocalPath", () => {
    const dir = makeTmp("sksync-containment-");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: join(dir, "home"),
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
    };
    const paths = resolvePaths(env);

    expect(normalizeRepo("owner/repo", paths.home).cacheKey).toBe("github.com/owner/repo");

    const repoDir = join(paths.reposDir, "github.com/owner/repo");
    mkdirSync(repoDir, { recursive: true });
    expect(
      resolveLockLocalPath(
        { repo: "owner/repo", commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
        paths,
      ),
    ).toBe(repoDir);

    // Arbitrary legacy localPath outside store must be rejected
    const outsideDir = join(dir, "outside");
    mkdirSync(outsideDir, { recursive: true });
    expect(
      resolveLockLocalPath(
        {
          repo: "owner/missing",
          commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          localPath: outsideDir,
        },
        paths,
      ),
    ).toBeUndefined();

    // Path traversal via repo cacheKey must be rejected
    expect(
      resolveLockLocalPath(
        {
          repo: "https://example.com/../../etc/passwd",
          commit: "cccccccccccccccccccccccccccccccccccccccc",
        },
        paths,
      ),
    ).toBeUndefined();
  });

  test("pruneStoreCache protects live symlink targets and legacy <commit>-<hash> prefixes", () => {
    const dir = makeTmp("sksync-prune-v2-");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: join(dir, "home"),
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
    };
    const paths = resolvePaths(env);
    const commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    const liveRepo = join(paths.reposDir, "github.com/acme/live");
    const liveCheckout = join(paths.checkoutsDir, "github.com/acme/live", `${commit}-12345678`);
    const staleCheckout = join(paths.checkoutsDir, "github.com/acme/live", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    const symlinkRepo = join(paths.reposDir, "github.com/acme/sym");
    const symlinkSkill = join(symlinkRepo, "skills/keep-me");
    const orphanRepo = join(paths.reposDir, "github.com/acme/orphan");

    for (const d of [liveRepo, liveCheckout, staleCheckout, symlinkRepo, orphanRepo]) {
      mkdirSync(join(d, ".git"), { recursive: true });
    }
    mkdirSync(symlinkSkill, { recursive: true });

    const keepLocalPaths = new Set<string>([symlinkSkill]);
    const keepPrefixes = new Set<string>();
    const kept = collectLockKeepPaths({ repo: "acme/live", commit }, paths);
    for (const p of kept.keepPaths) keepLocalPaths.add(p);
    for (const pref of kept.keepPrefixes) keepPrefixes.add(pref);

    const res = pruneStoreCache({
      reposDir: paths.reposDir,
      checkoutsDir: paths.checkoutsDir,
      keepLocalPaths,
      keepPrefixes,
      dryRun: false,
    });
    expect(res.removedCheckouts).toEqual([staleCheckout]);
    expect(res.removedRepos).toEqual([orphanRepo]);
    expect(existsSync(liveCheckout)).toBe(true);
    expect(existsSync(liveRepo)).toBe(true);
    expect(existsSync(symlinkRepo)).toBe(true);
  });

  test("doctor flags non-portable v1 lockfiles and passes clean on portable v2", () => {
    const dir = makeTmp("sksync-doc-lock-");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: join(dir, "home"),
      XDG_CONFIG_HOME: undefined,
      XDG_DATA_HOME: undefined,
      XDG_CACHE_HOME: undefined,
      PATH: "/usr/bin:/bin",
    };
    const paths = resolvePaths(env);
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(
      paths.lockPath,
      JSON.stringify({
        version: 1,
        sources: {
          demo: {
            repo: "owner/demo",
            url: "file:///Users/alice/demo.git",
            commit: "1111111111111111111111111111111111111111",
            localPath: "/Users/alice/.local/share/sksync/repos/github.com/owner/demo",
          },
        },
      }),
      "utf8",
    );
    expect(runDoctor(paths, env).issues.some((i) => i.code === "LOCKFILE_NON_PORTABLE")).toBe(true);

    saveLockfile(paths.lockPath, {
      version: 2,
      sources: {
        demo: {
          repo: "owner/demo",
          url: "https://github.com/owner/demo.git",
          commit: "1111111111111111111111111111111111111111",
        },
      },
    });
    expect(runDoctor(paths, env).issues.some((i) => i.code === "LOCKFILE_NON_PORTABLE")).toBe(false);
  });
});
