import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkForUpdateNotice,
  detectBunGlobalInstall,
  detectInstallMethod,
  isNewerVersion,
  isTruthyEnv,
  parseSemver,
  pickNewestRelease,
  shouldCheckForUpdates,
  updateCachePath,
  validateRef,
} from "../src/update";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "sksync-upd-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("update helpers", () => {
  test("compares semver numerically and ignores prereleases", () => {
    expect(parseSemver("v0.10.2")).toEqual([0, 10, 2]);
    expect(parseSemver("0.3.0-beta.1")).toBeNull();
    expect(isNewerVersion("0.10.0", "0.2.0")).toBe(true);
    expect(isNewerVersion("0.2.0", "0.10.0")).toBe(false);
    expect(isNewerVersion("0.3.0", "0.3.0")).toBe(false);
  });

  test("skips update checks in CI, non-TTY, json, offline, or self-update", () => {
    expect(isTruthyEnv("true")).toBe(true);
    expect(isTruthyEnv("1")).toBe(true);
    expect(isTruthyEnv("false")).toBe(false);
    expect(isTruthyEnv("0")).toBe(false);
    expect(shouldCheckForUpdates({ command: "sync", flags: new Set(), env: {}, isStderrTTY: true })).toBe(true);
    expect(shouldCheckForUpdates({ command: "sync", flags: new Set(), env: { CI: "true" }, isStderrTTY: true })).toBe(false);
    expect(shouldCheckForUpdates({ command: "sync", flags: new Set(["--json"]), env: {}, isStderrTTY: true })).toBe(false);
    expect(shouldCheckForUpdates({ command: "sync", flags: new Set(["--offline"]), env: {}, isStderrTTY: true })).toBe(false);
    expect(shouldCheckForUpdates({ command: "sync", flags: new Set(), env: {}, isStderrTTY: false })).toBe(false);
    expect(shouldCheckForUpdates({ command: "self-update", flags: new Set(), env: {}, isStderrTTY: true })).toBe(false);
  });

  test("caches both success (24h) and failure backoff (6h) to avoid repeated hangs", async () => {
    const fakeHome = makeTmp();
    const env = { HOME: fakeHome };
    let calls = 0;

    // 1. First failure writes backoff cache so subsequent offline runs don't re-fetch
    const n1 = await checkForUpdateNotice({
      currentVersion: "0.3.0",
      env,
      now: 1000,
      fetcher: async () => {
        calls++;
        return null;
      },
    });
    expect(n1).toBeNull();
    expect(calls).toBe(1);

    const n2 = await checkForUpdateNotice({
      currentVersion: "0.3.0",
      env,
      now: 2000,
      fetcher: async () => {
        calls++;
        return { tagName: "v0.4.0", version: "0.4.0", htmlUrl: "https://example.com/v0.4.0" };
      },
    });
    expect(n2).toBeNull();
    expect(calls).toBe(1);

    // 2. After backoff expires, fetches and caches new release notice
    const n3 = await checkForUpdateNotice({
      currentVersion: "0.3.0",
      env,
      now: 1000 + 7 * 60 * 60 * 1000,
      fetcher: async () => {
        calls++;
        return { tagName: "v0.4.0", version: "0.4.0", htmlUrl: "https://example.com/v0.4.0" };
      },
    });
    expect(n3).toContain("0.3.0 -> 0.4.0");
    expect(calls).toBe(2);

    const cached = JSON.parse(readFileSync(updateCachePath(env), "utf8")) as { latestVersion?: string };
    expect(cached.latestVersion).toBe("0.4.0");
  });

  test("validates refs, picks newest release across sources, and detects install method", () => {
    expect(validateRef("v0.3.0")).toBe("v0.3.0");
    expect(validateRef("main")).toBe("main");
    expect(() => validateRef("--evil")).toThrow();
    expect(() => validateRef("v1.0; rm -rf /")).toThrow();
    expect(detectBunGlobalInstall("/$bunfs/root/sksync")).toBe(false);
    expect(detectBunGlobalInstall("/Users/me/.bun/install/global/node_modules/sksync-cli/src/cli.ts")).toBe(true);
    expect(detectBunGlobalInstall("/Users/me/.bun/install/global/node_modules/sksync/src/cli.ts")).toBe(true);
    expect(detectBunGlobalInstall("/Users/me/dev/sksync/src/cli.ts")).toBe(false);

    expect(detectInstallMethod("/Users/me/.local/lib/node_modules/sksync-cli/dist/cli.js")).toBe("npm-global");
    expect(detectInstallMethod("/Users/me/project/node_modules/sksync-cli/dist/cli.js")).toBe("other");
    expect(detectInstallMethod("/Users/me/Library/pnpm/global/5/node_modules/sksync-cli/dist/cli.js")).toBe("pnpm-global");
    expect(detectInstallMethod("/Users/me/.npm/_npx/123/node_modules/sksync-cli/dist/cli.js")).toBe("other");
    expect(detectInstallMethod("/$bunfs/root/sksync")).toBe("other");

    expect(
      pickNewestRelease([
        { tagName: "v0.6.10", version: "0.6.10", htmlUrl: "https://github.com/r/v0.6.10" },
        { tagName: "v0.7.1", version: "0.7.1", htmlUrl: "https://www.npmjs.com/package/sksync-cli/v/0.7.1" },
      ])?.version,
    ).toBe("0.7.1");
  });
});
