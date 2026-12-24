import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderCompletion } from "../src/completions";
import { ALL_HARNESSES } from "../src/types";
import { shouldCheckForUpdates } from "../src/update";

describe("shell completions", () => {
  test("renders zsh, bash, and fish scripts covering all commands and harnesses", () => {
    for (const shell of ["zsh", "bash", "fish"] as const) {
      const script = renderCompletion(shell);
      for (const cmd of ["init", "add", "remove", "sync", "update", "list", "doctor", "validate", "prune", "self-update", "completion"]) {
        expect(script).toContain(cmd);
      }
      for (const harness of ALL_HARNESSES) {
        expect(script).toContain(harness);
      }
      expect(script).toContain("__complete aliases");
    }

    // Syntax check generated scripts with available local shells
    execFileSync("bash", ["-n"], { input: renderCompletion("bash") });
    for (const shell of ["zsh", "fish"] as const) {
      try {
        execFileSync(shell, ["--version"], { stdio: "ignore" });
      } catch {
        continue;
      }
      execFileSync(shell, ["-n"], { input: renderCompletion(shell) });
    }
  });

  test("skips update checks for completion and __complete", () => {
    expect(
      shouldCheckForUpdates({
        command: "completion",
        flags: new Set(),
        env: {},
        isStderrTTY: true,
      }),
    ).toBe(false);
    expect(
      shouldCheckForUpdates({
        command: "__complete",
        flags: new Set(),
        env: {},
        isStderrTTY: true,
      }),
    ).toBe(false);
  });

  test("__complete aliases outputs configured aliases silently", () => {
    const dir = mkdtempSync(join(tmpdir(), "sksync-comp-"));
    try {
      const fakeHome = join(dir, "home");
      mkdirSync(join(fakeHome, ".config/sksync"), { recursive: true });
      writeFileSync(
        join(fakeHome, ".config/sksync/config.json"),
        JSON.stringify({
          version: 1,
          harnesses: ["codex"],
          sources: [
            { repo: "acme/alpha", alias: "alpha" },
            { repo: "acme/beta" },
          ],
        }),
      );
      const out = execFileSync(process.execPath, ["src/cli.ts", "__complete", "aliases", "-g"], {
        env: {
          ...process.env,
          HOME: fakeHome,
          XDG_CONFIG_HOME: undefined,
          XDG_DATA_HOME: undefined,
          XDG_CACHE_HOME: undefined,
        },
        encoding: "utf8",
      }).trim();
      expect(out.split("\n")).toEqual(["alpha", "beta"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
