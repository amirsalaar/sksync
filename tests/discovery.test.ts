import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverRepo, parseSkillFrontmatter } from "../src/discovery";

const dirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "sksync-disc-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe("parseSkillFrontmatter", () => {
  test("parses folded multiline YAML descriptions and line count", () => {
    const dir = makeTmp();
    const skillFile = join(dir, "SKILL.md");
    writeFileSync(
      skillFile,
      [
        "---",
        "name: email-gen",
        "description: >-",
        "  Draft verified emails",
        "  with live signatures.",
        "---",
        "",
        "# Body",
      ].join("\n"),
    );

    const parsed = parseSkillFrontmatter(skillFile);
    expect(parsed.name).toBe("email-gen");
    expect(parsed.description).toBe("Draft verified emails with live signatures.");
    expect(parsed.lineCount).toBe(8);
  });
});

describe("discoverRepo", () => {
  test("discovers Agent Plugins 1.0 catalog, plugins, standalone skills, and profiles", () => {
    const repo = makeTmp();
    mkdirSync(join(repo, "catalog"), { recursive: true });
    mkdirSync(join(repo, "plugins/dev-pack/skills/review-pr"), { recursive: true });
    mkdirSync(join(repo, "plugins/dev-pack/hooks"), { recursive: true });
    mkdirSync(join(repo, "skills/audit"), { recursive: true });

    writeFileSync(
      join(repo, "catalog/marketplace.json"),
      JSON.stringify({
        name: "acme-mkt",
        displayName: "Acme",
        description: "Acme marketplace",
        owner: { name: "Acme" },
        plugins: [{ source: { type: "local", path: "./plugins/dev-pack" }, category: "Dev" }],
        skills: [{ path: "skills/audit" }],
        profiles: {
          eng: { plugins: ["dev-pack"], skills: ["audit"], claudePlugins: ["dev-pack"] },
        },
      }),
    );
    writeFileSync(
      join(repo, "plugins/dev-pack/plugin.json"),
      JSON.stringify({ name: "dev-pack", version: "1.0.0", description: "Dev workflows" }),
    );
    writeFileSync(join(repo, "plugins/dev-pack/hooks/hooks.json"), "{}");
    writeFileSync(
      join(repo, "plugins/dev-pack/skills/review-pr/SKILL.md"),
      "---\nname: review-pr\ndescription: Review pull requests.\n---\nBody\n",
    );
    writeFileSync(
      join(repo, "skills/audit/SKILL.md"),
      "---\nname: audit\ndescription: Audit skills.\n---\nBody\n",
    );

    const discovered = discoverRepo(repo);
    expect(discovered.marketplaceName).toBe("acme-mkt");
    expect(discovered.plugins.length).toBe(1);
    expect(discovered.plugins[0]?.name).toBe("dev-pack");
    expect(discovered.plugins[0]?.hasClaudeNative).toBe(true);
    expect(discovered.plugins[0]?.skills.map((s) => s.name)).toEqual(["review-pr"]);
    expect(discovered.standaloneSkills.map((s) => s.name)).toEqual(["audit"]);
    expect(discovered.profiles.eng?.plugins).toEqual(["dev-pack"]);
  });

  test("discovers plain multi-skill repository with top-level skill directories", () => {
    const repo = makeTmp();
    mkdirSync(join(repo, "gog"), { recursive: true });
    mkdirSync(join(repo, "gog-gmail"), { recursive: true });
    writeFileSync(join(repo, "gog/SKILL.md"), "---\nname: gog\ndescription: gog CLI\n---\n");
    writeFileSync(
      join(repo, "gog-gmail/SKILL.md"),
      "---\nname: gog-gmail\ndescription: Gmail via gog\n---\n",
    );

    const discovered = discoverRepo(repo);
    expect(discovered.marketplaceName).toBeNull();
    expect(discovered.standaloneSkills.map((s) => s.name)).toEqual(["gog", "gog-gmail"]);
  });

  test("prefers top-level published skills over internal .agents/skills/ (archify pattern)", () => {
    const repo = makeTmp();
    mkdirSync(join(repo, ".agents/skills/internal-review"), { recursive: true });
    mkdirSync(join(repo, ".agents/skills/internal-tuning"), { recursive: true });
    mkdirSync(join(repo, "pub-a"), { recursive: true });
    mkdirSync(join(repo, "pub-b"), { recursive: true });

    writeFileSync(
      join(repo, ".agents/skills/internal-review/SKILL.md"),
      "---\nname: internal-review\ndescription: Repo-internal review skill.\n---\n",
    );
    writeFileSync(
      join(repo, ".agents/skills/internal-tuning/SKILL.md"),
      "---\nname: internal-tuning\ndescription: Repo-internal tuning skill.\n---\n",
    );
    writeFileSync(
      join(repo, "pub-a/SKILL.md"),
      "---\nname: pub-a\ndescription: Published skill A.\n---\n",
    );
    writeFileSync(
      join(repo, "pub-b/SKILL.md"),
      "---\nname: pub-b\ndescription: Published skill B.\n---\n",
    );

    const discovered = discoverRepo(repo);
    expect(discovered.standaloneSkills.map((s) => s.name)).toEqual(["pub-a", "pub-b"]);
  });

  test("falls back to .agents/skills/ only when no manifest, skills/, root, or top-level skills exist", () => {
    const repo = makeTmp();
    mkdirSync(join(repo, ".agents/skills/repo-only"), { recursive: true });
    writeFileSync(
      join(repo, ".agents/skills/repo-only/SKILL.md"),
      "---\nname: repo-only\ndescription: Only skill in .agents/skills.\n---\n",
    );

    const discovered = discoverRepo(repo);
    expect(discovered.standaloneSkills.map((s) => s.name)).toEqual(["repo-only"]);
  });

  test("discovers sksync's bundled skills under skills/ with lean metadata", () => {
    const discovered = discoverRepo(join(import.meta.dir, ".."));
    const selfSkill = discovered.standaloneSkills.find((s) => s.name === "sksync");
    expect(selfSkill).toBeDefined();
    expect(selfSkill?.description.length).toBeGreaterThan(50);
    expect(selfSkill?.description.length).toBeLessThanOrEqual(450);
    expect(selfSkill?.lineCount).toBeLessThanOrEqual(500);

    const auditSkill = discovered.standaloneSkills.find((s) => s.name === "skill-audit");
    expect(auditSkill).toBeDefined();
    expect(auditSkill?.description.length).toBeLessThanOrEqual(260);
    expect(auditSkill?.lineCount).toBeLessThanOrEqual(150);

    const migrateSkill = discovered.standaloneSkills.find((s) => s.name === "migrate-to-sksync");
    expect(migrateSkill).toBeDefined();
    expect(migrateSkill?.description.startsWith("Use when")).toBe(true);
    expect(migrateSkill?.description.length).toBeLessThanOrEqual(260);
    expect(migrateSkill?.lineCount).toBeLessThanOrEqual(180);
  });
});
