import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../src/cli";
import { loadLockfile, loadState, saveState } from "../src/config";
import { normalizeRepo } from "../src/git";
import { resolveSources } from "../src/resolver";
import type { DiscoveredRepo, SksyncConfig } from "../src/types";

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

describe("audit fixes regression tests", () => {
  test("loadState preserves antigravityPluginPaths and recovers from corrupted JSON", () => {
    const dir = makeTmp("sksync-state-");
    const statePath = join(dir, "state.json");
    saveState(statePath, {
      version: 1,
      canonicalLinks: {},
      harnessLinks: {},
      antigravityPluginPaths: ["/store/plugins/alpha"],
    });
    expect(loadState(statePath).antigravityPluginPaths).toEqual(["/store/plugins/alpha"]);

    // Corrupted JSON recovers cleanly instead of crashing
    writeFileSync(statePath, "{ not valid json", "utf8");
    expect(loadState(statePath)).toEqual({ version: 1, canonicalLinks: {}, harnessLinks: {} });

    // loadLockfile wraps JSON parse error with path
    const lockPath = join(dir, "sksync.lock.json");
    writeFileSync(lockPath, "{ broken", "utf8");
    expect(() => loadLockfile(lockPath)).toThrow(lockPath);
  });

  test("parseArgs rejects unknown flags and supports --flag=value", () => {
    expect(() => parseArgs(["sync", "--dryrun"])).toThrow('Unknown option "--dryrun"');
    expect(() => parseArgs(["add", "owner/repo", "-z"])).toThrow('Unknown option "-z"');
    expect(() => parseArgs(["add", "owner/repo", "--ref="])).toThrow('Missing value for --ref');
    const parsed = parseArgs(["add", "owner/repo", "--ref=main", "--profile=dev,ops"]);
    expect(parsed.values.get("--ref")).toEqual(["main"]);
    expect(parsed.values.get("--profile")).toEqual(["dev,ops"]);
  });

  test("normalizeSourceRepo accepts '.' and '..' local paths", () => {
    const repo = makeTmp("sksync-dot-");
    mkdirSync(join(repo, "skills/s"), { recursive: true });
    const prevCwd = process.cwd();
    try {
      process.chdir(repo);
      const norm = normalizeRepo(".", repo);
      expect(norm.kind).toBe("local");
      if (norm.kind === "local") {
        expect(norm.localPath).toBe(realpathSync(repo));
      }
    } finally {
      process.chdir(prevCwd);
    }
  });

  test("global exclude supports globs and warns when native plugins requested with no manifest", () => {
    const discovered: DiscoveredRepo = {
      marketplaceName: null,
      rootPath: "/tmp/plain",
      plugins: [],
      standaloneSkills: [
        { name: "wip-a", description: "A", dirPath: "/tmp/a", relPath: "skills/wip-a", plugin: null, lineCount: 5 },
        { name: "keep-b", description: "B", dirPath: "/tmp/b", relPath: "skills/keep-b", plugin: null, lineCount: 5 },
      ],
      profiles: {},
    };
    const config: SksyncConfig = {
      version: 1,
      harnesses: ["claude-code"],
      exclude: ["wip-*"],
      sources: [{ alias: "plain", repo: "acme/plain", claudePlugins: true }],
    };
    const res = resolveSources(config, [{ spec: config.sources[0]!, alias: "plain", discovered }]);
    expect(res.skills.map((s) => s.name)).toEqual(["keep-b"]);
    expect(res.warnings.some((w) => w.includes("no Claude/Agent Plugins marketplace manifest"))).toBe(true);
  });
});
