import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli";
import { validateMarketplaceRepo } from "../src/doctor";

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

describe("sksync validate / portability rules", () => {
  test("flags SKILL_ONLY_PLUGIN, NON_PORTABLE_COMMANDS, HOOK_PATH_NOT_PORTABLE, PLUGIN_ROOT_DOT, and MISSING_DESCRIPTION", async () => {
    const repo = makeTmp("sksync-val-");
    mkdirSync(join(repo, ".claude-plugin"), { recursive: true });
    mkdirSync(join(repo, "catalog"), { recursive: true });
    mkdirSync(join(repo, "plugins/wrapper/skills/only-skill"), { recursive: true });
    mkdirSync(join(repo, "plugins/cmd-pack/commands"), { recursive: true });
    mkdirSync(join(repo, "plugins/cmd-pack/hooks"), { recursive: true });
    mkdirSync(join(repo, "plugins/cmd-pack/skills/cmd-skill"), { recursive: true });

    writeFileSync(
      join(repo, ".claude-plugin/marketplace.json"),
      JSON.stringify({ name: "bad-mp", metadata: { pluginRoot: "." }, plugins: [] }),
    );
    writeFileSync(
      join(repo, "catalog/marketplace.json"),
      JSON.stringify({
        name: "bad-mp",
        plugins: [
          { source: { type: "local", path: "./plugins/wrapper" } },
          { source: { type: "local", path: "./plugins/cmd-pack" } },
        ],
      }),
    );
    writeFileSync(join(repo, "plugins/wrapper/plugin.json"), JSON.stringify({ name: "wrapper" }));
    writeFileSync(
      join(repo, "plugins/wrapper/skills/only-skill/SKILL.md"),
      "---\nname: only-skill\ndescription: \"\"\n---\n",
    );
    writeFileSync(join(repo, "plugins/cmd-pack/plugin.json"), JSON.stringify({ name: "cmd-pack" }));
    writeFileSync(join(repo, "plugins/cmd-pack/commands/run.md"), "# cmd");
    writeFileSync(join(repo, "plugins/cmd-pack/hooks/hooks.json"), "{}");
    writeFileSync(
      join(repo, "plugins/cmd-pack/skills/cmd-skill/SKILL.md"),
      "---\nname: cmd-skill\ndescription: Valid.\n---\n",
    );

    const codes = new Set(validateMarketplaceRepo(repo).map((i) => i.code));
    expect(codes.has("PLUGIN_ROOT_DOT")).toBe(true);
    expect(codes.has("SKILL_ONLY_PLUGIN")).toBe(true);
    expect(codes.has("NON_PORTABLE_COMMANDS")).toBe(true);
    expect(codes.has("HOOK_PATH_NOT_PORTABLE")).toBe(true);
    expect(codes.has("MISSING_DESCRIPTION")).toBe(true);
    expect(codes.has("MISSING_AGENT_PLUGINS_MANIFEST")).toBe(true);

    // Non-strict exits 0 on warnings; --strict exits 1
    expect(await main(["validate", repo], process.env, repo)).toBe(0);
    expect(await main(["validate", repo, "--strict"], process.env, repo)).toBe(1);
  });

  test("passes --strict on clean standalone skills repo", async () => {
    const repo = makeTmp("sksync-val-clean-");
    mkdirSync(join(repo, "skills/good-skill"), { recursive: true });
    writeFileSync(
      join(repo, "skills/good-skill/SKILL.md"),
      "---\nname: good-skill\ndescription: Focused, portable skill.\n---\n# Good\n",
    );

    expect(validateMarketplaceRepo(repo)).toEqual([]);
    expect(await main(["validate", repo, "--strict"], process.env, repo)).toBe(0);
  });

  test("formats missing flag values cleanly without a raw stack trace", () => {
    const cliPath = join(import.meta.dir, "../src/cli.ts");
    const res = spawnSync(process.execPath, [cliPath, "--harnesses"], {
      encoding: "utf8",
      env: { ...process.env, CI: "true" },
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('sksync error: Missing value for --harnesses.');
    expect(res.stderr).not.toContain("at parseArgs");
  });
});
