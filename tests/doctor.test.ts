import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor } from "../src/doctor";
import { resolvePaths } from "../src/paths";

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "sksync-doc-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("runDoctor", () => {
  test("detects broken symlinks, broken hook binaries, stale Claude caches, and Codex plugin duplicates", () => {
    const fakeHome = makeTmp();
    const paths = resolvePaths({ HOME: fakeHome });

    mkdirSync(paths.canonicalSkillsDir, { recursive: true });
    mkdirSync(join(paths.canonicalSkillsDir, "dup-skill"), { recursive: true });
    writeFileSync(
      join(paths.canonicalSkillsDir, "dup-skill/SKILL.md"),
      "---\nname: dup-skill\ndescription: Valid skill.\n---\nBody\n",
    );

    // 1. Broken symlink
    symlinkSync("/nonexistent/target/skill", join(paths.canonicalSkillsDir, "dead-link"));

    // 2. Broken hook binary in Claude settings.json
    mkdirSync(paths.claudeDir, { recursive: true });
    writeFileSync(
      join(paths.claudeDir, "settings.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "$HOME/deleted-tool/bin/missing-hook" }],
            },
          ],
        },
      }),
    );

    // 3. Stale Claude cache directory (must NOT flag sibling version dir matching installed version)
    const activeCache = join(paths.claudeDir, "plugins/cache/mkt/pkg/deadbeef1234");
    const siblingVersionCache = join(paths.claudeDir, "plugins/cache/mkt/pkg/2.0.0");
    const staleCache = join(paths.claudeDir, "plugins/cache/mkt/pkg/1.0.0");
    mkdirSync(activeCache, { recursive: true });
    mkdirSync(siblingVersionCache, { recursive: true });
    mkdirSync(staleCache, { recursive: true });
    writeFileSync(
      join(paths.claudeDir, "plugins/installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { "pkg@mkt": [{ installPath: activeCache, version: "2.0.0" }] },
      }),
    );

    // 4. Codex plugin duplicating canonical skill
    const codexDupDir = join(paths.codexDir, "plugins/cache/mkt/pkg/1.0.0/skills/dup-skill");
    mkdirSync(codexDupDir, { recursive: true });
    writeFileSync(join(codexDupDir, "SKILL.md"), "---\nname: dup-skill\ndescription: dup\n---\n");
    writeFileSync(
      join(paths.codexDir, "config.toml"),
      '[plugins."pkg@mkt"]\nenabled = true\n',
    );

    // 5. Hermes config missing external_dirs
    mkdirSync(paths.hermesDir, { recursive: true });
    writeFileSync(join(paths.hermesDir, "config.yaml"), "skills:\n  external_dirs: []\n");

    const report = runDoctor(paths);
    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain("BROKEN_SYMLINK");
    expect(codes).toContain("BROKEN_HOOK_BINARY");
    expect(codes).toContain("STALE_CLAUDE_CACHE");
    const stalePaths = report.issues
      .filter((i) => i.code === "STALE_CLAUDE_CACHE")
      .map((i) => i.path);
    expect(stalePaths).toEqual([staleCache]);
    expect(codes).toContain("CODEX_PLUGIN_DUPLICATE");
    expect(codes).toContain("HERMES_MISSING_EXTERNAL_DIR");
  });
});
