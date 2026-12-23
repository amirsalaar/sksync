import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { discoverRepo, parseSkillFrontmatter } from "./discovery";
import { resolveLockLocalPath } from "./git";
import { getClaudePluginDeliveredSkills, readCodexPluginState } from "./harnesses";
import { resolveProjectPaths, type RuntimePaths } from "./paths";
import type { DoctorIssue, DoctorReport, LockSourceEntry, SksyncLockfile } from "./types";

/**
 * Validate a marketplace or skills repository for portability and packaging hygiene:
 * - SKILL_ONLY_PLUGIN: plugins/<name>/ wrapper with no non-skill components
 * - NON_PORTABLE_COMMANDS: commands/ dir (ignored natively by Antigravity, Codex, Pi, Hermes, etc.)
 * - HOOK_PATH_NOT_PORTABLE: hooks/hooks.json without root hooks.json (ignored natively by Antigravity)
 * - PLUGIN_ROOT_DOT: metadata.pluginRoot === "." in .claude-plugin/marketplace.json (breaks npx skills)
 * - MISSING_DESCRIPTION / LONG_DESCRIPTION / LONG_SKILL_BODY on discovered skills
 */
export function validateMarketplaceRepo(targetPath: string, harnessLabel = "repo"): DoctorIssue[] {
  const issues: DoctorIssue[] = [];
  const root = resolve(targetPath);
  if (!existsSync(root)) {
    return [
      {
        severity: "error",
        code: "PATH_NOT_FOUND",
        harness: harnessLabel,
        path: root,
        message: `Path does not exist: ${root}`,
      },
    ];
  }

  // 1. Check .claude-plugin/marketplace.json for metadata.pluginRoot: "."
  const claudeMarketplacePath = join(root, ".claude-plugin", "marketplace.json");
  if (existsSync(claudeMarketplacePath)) {
    try {
      const mp = JSON.parse(readFileSync(claudeMarketplacePath, "utf8")) as unknown;
      if (isRecord(mp) && isRecord(mp.metadata) && mp.metadata.pluginRoot === ".") {
        issues.push({
          severity: "warn",
          code: "PLUGIN_ROOT_DOT",
          harness: harnessLabel,
          path: claudeMarketplacePath,
          message: `.claude-plugin/marketplace.json sets metadata.pluginRoot to ".", which breaks "npx skills add . --list" without --full-depth.`,
          fix: `Omit metadata.pluginRoot (or move plugins under a subdirectory).`,
        });
      }
    } catch {
      issues.push({
        severity: "error",
        code: "INVALID_MARKETPLACE_JSON",
        harness: harnessLabel,
        path: claudeMarketplacePath,
        message: `Could not parse ${claudeMarketplacePath}.`,
      });
    }
  }

  const discovered = discoverRepo(root);
  const allSkills = [...discovered.standaloneSkills];

  // 2. Inspect plugins for portability rules
  for (const plugin of discovered.plugins) {
    allSkills.push(...plugin.skills);

    const hasCommandsDir = existsSync(join(plugin.dirPath, "commands"));
    const hasHooksDir = existsSync(join(plugin.dirPath, "hooks"));
    const hasNestedHooksJson = existsSync(join(plugin.dirPath, "hooks", "hooks.json"));
    const hasRootHooksJson = existsSync(join(plugin.dirPath, "hooks.json"));
    const hasRootPluginJson = existsSync(join(plugin.dirPath, "plugin.json"));
    const hasLegacyManifest =
      existsSync(join(plugin.dirPath, ".claude-plugin", "plugin.json")) ||
      existsSync(join(plugin.dirPath, ".codex-plugin", "plugin.json"));
    const hasAnyNonSkill =
      plugin.hasClaudeNative ||
      plugin.hasAntigravityNonSkill ||
      plugin.hasCodexNonSkill ||
      plugin.hasMcp ||
      hasCommandsDir ||
      hasHooksDir;

    if (!hasRootPluginJson && hasLegacyManifest) {
      issues.push({
        severity: "info",
        code: "MISSING_AGENT_PLUGINS_MANIFEST",
        harness: harnessLabel,
        path: plugin.dirPath,
        message: `Plugin "${plugin.name}" has a harness-specific manifest without a root Agent Plugins v1.1.0 plugin.json.`,
        fix: `Add an additive root plugin.json ("$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json") while keeping existing overlays intact.`,
      });
    } else if (hasRootPluginJson) {
      try {
        const rootManifest = JSON.parse(readFileSync(join(plugin.dirPath, "plugin.json"), "utf8")) as unknown;
        const schema = isRecord(rootManifest) ? rootManifest.$schema : undefined;
        if (
          typeof schema !== "string" ||
          !schema.startsWith("https://agent-plugins.org/schemas/")
        ) {
          issues.push({
            severity: "info",
            code: "MISSING_AGENT_PLUGINS_MANIFEST",
            harness: harnessLabel,
            path: join(plugin.dirPath, "plugin.json"),
            message: `Plugin "${plugin.name}" root plugin.json does not declare an Agent Plugins $schema (expected v1.1.0).`,
            fix: `Set "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json" in plugin.json.`,
          });
        }
      } catch {
        // Invalid JSON is flagged by native validators
      }
    }

    if (plugin.skills.length > 0 && !hasAnyNonSkill) {
      issues.push({
        severity: "warn",
        code: "SKILL_ONLY_PLUGIN",
        harness: harnessLabel,
        path: plugin.dirPath,
        message: `Plugin "${plugin.name}" (${plugin.relPath}) only wraps skills with no hooks, MCP, agents, rules, commands, or scripts.`,
        fix: `Move standalone skills to skills/<name>/SKILL.md instead of wrapping them in plugins/.`,
      });
    }

    if (hasCommandsDir) {
      issues.push({
        severity: "warn",
        code: "NON_PORTABLE_COMMANDS",
        harness: harnessLabel,
        path: join(plugin.dirPath, "commands"),
        message: `Plugin "${plugin.name}" uses commands/, which is ignored natively by Antigravity, Codex, Pi, Hermes, Cursor, and OpenCode.`,
        fix: `Convert each command into a skill under skills/<name>/SKILL.md.`,
      });
    }

    if (hasNestedHooksJson && !hasRootHooksJson) {
      issues.push({
        severity: "info",
        code: "HOOK_PATH_NOT_PORTABLE",
        harness: harnessLabel,
        path: join(plugin.dirPath, "hooks", "hooks.json"),
        message: `Plugin "${plugin.name}" places hooks at hooks/hooks.json without a root hooks.json (native Antigravity discovery requires root hooks.json).`,
        fix: `Add a root hooks.json for portable discovery.`,
      });
    }
  }

  // 3. Skill frontmatter & body hygiene (dedupe by resolved path)
  const seenSkillPaths = new Set<string>();
  for (const skill of allSkills) {
    const skillFile = join(skill.dirPath, "SKILL.md");
    if (seenSkillPaths.has(skillFile)) continue;
    seenSkillPaths.add(skillFile);

    if (skill.description.length === 0) {
      issues.push({
        severity: "warn",
        code: "MISSING_DESCRIPTION",
        harness: harnessLabel,
        path: skillFile,
        message: `Skill "${skill.name}" has an empty frontmatter description.`,
      });
    } else if (skill.description.length > 600) {
      issues.push({
        severity: "info",
        code: "LONG_DESCRIPTION",
        harness: harnessLabel,
        path: skillFile,
        message: `Skill "${skill.name}" description is ${skill.description.length} chars (target <= 400 chars / ~100 tokens).`,
      });
    }
    if (skill.lineCount > 500) {
      issues.push({
        severity: "info",
        code: "LONG_SKILL_BODY",
        harness: harnessLabel,
        path: skillFile,
        message: `Skill "${skill.name}" SKILL.md is ${skill.lineCount} lines (target <= 500 lines; move details to references/).`,
      });
    }
  }

  return issues;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scanBrokenSymlinks(dir: string, harness: string, issues: DoctorIssue[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    let stats;
    try {
      stats = lstatSync(full);
    } catch {
      continue;
    }
    if (stats.isSymbolicLink() && !existsSync(full)) {
      issues.push({
        severity: "error",
        code: "BROKEN_SYMLINK",
        harness,
        path: full,
        message: `Broken symlink "${entry.name}" -> ${readlinkSync(full)}`,
        fix: `Remove "${full}" or re-run "sksync sync".`,
      });
    }
  }
}

function scanBrokenHookPaths(
  filePath: string,
  harness: string,
  homeDir: string,
  issues: DoctorIssue[],
): void {
  if (!existsSync(filePath)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    issues.push({
      severity: "error",
      code: "INVALID_JSON",
      harness,
      path: filePath,
      message: `Invalid JSON in ${filePath}`,
    });
    return;
  }
  if (!isRecord(parsed) || !isRecord(parsed.hooks)) return;

  for (const [event, entries] of Object.entries(parsed.hooks)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!isRecord(entry) || !Array.isArray(entry.hooks)) continue;
      for (const hook of entry.hooks) {
        if (!isRecord(hook) || typeof hook.command !== "string") continue;
        const cmd = hook.command.trim();
        // Check direct absolute or $HOME-prefixed executable paths (ignore shell control expressions like "if [ ...")
        const directMatch = cmd.match(/^(?:\$HOME|~|\/[^\s'"]+)[^\s'"]*/);
        if (!directMatch) continue;
        const rawPath = directMatch[0];
        if (rawPath === "/bin/sh" || rawPath === "/usr/bin/env" || rawPath === "bash") continue;
        const expanded = rawPath.replace(/^\$HOME\b/, homeDir).replace(/^~/, homeDir);
        if (expanded.startsWith("/") && !existsSync(expanded)) {
          issues.push({
            severity: "error",
            code: "BROKEN_HOOK_BINARY",
            harness,
            path: filePath,
            message: `${event} hook references missing binary: ${rawPath}`,
            fix: `Remove the orphaned ${event} hook entry from ${filePath}.`,
          });
        }
      }
    }
  }
}

function scanCodexDuplicatePlugins(
  codexDir: string,
  canonicalNames: ReadonlySet<string>,
  issues: DoctorIssue[],
): void {
  const cacheDir = join(codexDir, "plugins", "cache");
  if (!existsSync(cacheDir)) return;

  const { installedAndEnabled } = readCodexPluginState(codexDir);
  for (const pluginId of installedAndEnabled) {
    const atIdx = pluginId.lastIndexOf("@");
    if (atIdx <= 0) continue;
    const pluginName = pluginId.slice(0, atIdx);
    const marketplace = pluginId.slice(atIdx + 1);
    const pluginCacheDir = join(cacheDir, marketplace, pluginName);
    if (!existsSync(pluginCacheDir)) continue;

    const versions = readdirSync(pluginCacheDir, { withFileTypes: true }).filter((d) =>
      d.isDirectory(),
    );
    const dupSkills = new Set<string>();
    for (const ver of versions) {
      for (const root of [
        join(pluginCacheDir, ver.name, "skills"),
        join(pluginCacheDir, ver.name, ".claude", "skills"),
      ]) {
        if (!existsSync(root)) continue;
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
          if (canonicalNames.has(entry.name) && existsSync(join(root, entry.name, "SKILL.md"))) {
            dupSkills.add(entry.name);
          }
        }
      }
    }
    if (dupSkills.size > 0) {
      const list = [...dupSkills].sort().join(", ");
      issues.push({
        severity: "warn",
        code: "CODEX_PLUGIN_DUPLICATE",
        harness: "codex",
        path: pluginCacheDir,
        message: `Codex plugin "${pluginId}" duplicates canonical ~/.agents/skills: ${list}`,
        fix: `Run "codex plugin remove ${pluginId}" if you only need its skills (Codex reads ~/.agents/skills natively).`,
      });
    }
  }
}

function scanStaleClaudeCaches(claudeDir: string, issues: DoctorIssue[]): void {
  const cacheDir = join(claudeDir, "plugins", "cache");
  const installedPath = join(claudeDir, "plugins", "installed_plugins.json");
  if (!existsSync(cacheDir) || !existsSync(installedPath)) return;

  const activePaths = new Set<string>();
  try {
    const installed = JSON.parse(readFileSync(installedPath, "utf8")) as unknown;
    if (isRecord(installed) && isRecord(installed.plugins)) {
      for (const records of Object.values(installed.plugins)) {
        if (!Array.isArray(records)) continue;
        for (const rec of records) {
          if (isRecord(rec) && typeof rec.installPath === "string") {
            const resolved = resolve(rec.installPath);
            activePaths.add(resolved);
            // Claude Code also materializes sibling <version> directories alongside <gitCommitSha>
            if (typeof rec.version === "string" && rec.version.trim().length > 0) {
              activePaths.add(resolve(dirname(resolved), rec.version.trim()));
            }
          }
        }
      }
    }
  } catch {
    return;
  }

  for (const mkt of readdirSync(cacheDir, { withFileTypes: true })) {
    if (!mkt.isDirectory()) continue;
    for (const plugin of readdirSync(join(cacheDir, mkt.name), { withFileTypes: true })) {
      if (!plugin.isDirectory()) continue;
      for (const ver of readdirSync(join(cacheDir, mkt.name, plugin.name), { withFileTypes: true })) {
        if (!ver.isDirectory()) continue;
        const verPath = resolve(join(cacheDir, mkt.name, plugin.name, ver.name));
        if (!activePaths.has(verPath)) {
          issues.push({
            severity: "info",
            code: "STALE_CLAUDE_CACHE",
            harness: "claude-code",
            path: verPath,
            message: `Unreferenced Claude plugin cache version: ${mkt.name}/${plugin.name}/${ver.name}`,
            fix: `Safe to delete after verifying installed_plugins.json: rm -rf "${verPath}"`,
          });
        }
      }
    }
  }
}

export function runDoctor(
  paths: RuntimePaths,
  env: NodeJS.ProcessEnv = process.env,
  projectRoot?: string | null,
): DoctorReport {
  const issues: DoctorIssue[] = [];
  const canonicalNames = new Set<string>();
  let totalDescChars = 0;

  // 1. Scan broken symlinks across canonical and symlinked harness dirs
  scanBrokenSymlinks(paths.canonicalSkillsDir, "canonical", issues);
  scanBrokenSymlinks(paths.claudeSkillsDir, "claude-code", issues);
  scanBrokenSymlinks(paths.cursorSkillsDir, "cursor", issues);
  scanBrokenSymlinks(paths.opencodeSkillsDir, "opencode", issues);
  scanBrokenSymlinks(join(paths.antigravityConfigDir, "skills"), "antigravity", issues);
  scanBrokenSymlinks(paths.copilotSkillsDir, "github-copilot", issues);

  // 2. Scan canonical skills for hygiene (Uber bar: concise descriptions, <500-line body)
  if (existsSync(paths.canonicalSkillsDir)) {
    for (const entry of readdirSync(paths.canonicalSkillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      const skillDir = join(paths.canonicalSkillsDir, entry.name);
      const skillFile = join(skillDir, "SKILL.md");
      if (!existsSync(skillFile)) continue;

      canonicalNames.add(entry.name);
      const { description, lineCount } = parseSkillFrontmatter(skillFile);
      totalDescChars += entry.name.length + description.length + 24;

      if (description.length === 0) {
        issues.push({
          severity: "warn",
          code: "MISSING_DESCRIPTION",
          harness: "canonical",
          path: skillFile,
          message: `Skill "${entry.name}" has an empty frontmatter description.`,
        });
      } else if (description.length > 600) {
        issues.push({
          severity: "info",
          code: "LONG_DESCRIPTION",
          harness: "canonical",
          path: skillFile,
          message: `Skill "${entry.name}" description is ${description.length} chars (target <= 400 chars / ~100 tokens).`,
        });
      }
      if (lineCount > 500) {
        issues.push({
          severity: "info",
          code: "LONG_SKILL_BODY",
          harness: "canonical",
          path: skillFile,
          message: `Skill "${entry.name}" SKILL.md is ${lineCount} lines (target <= 500 lines; move details to references/).`,
        });
      }
    }
  }

  // 3. Claude Code plugin vs ~/.claude/skills duplicate check
  const claudePluginSkills = getClaudePluginDeliveredSkills(paths.claudeDir, env);
  if (existsSync(paths.claudeSkillsDir)) {
    for (const entry of readdirSync(paths.claudeSkillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (claudePluginSkills.has(entry.name) && existsSync(join(paths.claudeSkillsDir, entry.name, "SKILL.md"))) {
        issues.push({
          severity: "warn",
          code: "CLAUDE_PLUGIN_DUPLICATE",
          harness: "claude-code",
          path: join(paths.claudeSkillsDir, entry.name),
          message: `Skill "${entry.name}" exists in ~/.claude/skills AND is already delivered by an enabled Claude plugin.`,
          fix: `Run "sksync sync" to prune the duplicate symlink from ~/.claude/skills.`,
        });
      }
    }
  }

  // 4. Codex plugin vs canonical ~/.agents/skills duplicate check
  scanCodexDuplicatePlugins(paths.codexDir, canonicalNames, issues);

  // 4b. GitHub Copilot installed plugin vs canonical ~/.agents/skills duplicate check
  const copilotPluginsDir = join(paths.copilotDir, "installed-plugins");
  if (existsSync(copilotPluginsDir)) {
    for (const mp of readdirSync(copilotPluginsDir, { withFileTypes: true })) {
      if (!mp.isDirectory()) continue;
      const mpDir = join(copilotPluginsDir, mp.name);
      for (const pl of readdirSync(mpDir, { withFileTypes: true })) {
        if (!pl.isDirectory()) continue;
        const plSkillsDir = join(mpDir, pl.name, "skills");
        if (!existsSync(plSkillsDir)) continue;
        const dups: string[] = [];
        for (const sk of readdirSync(plSkillsDir, { withFileTypes: true })) {
          if (!sk.isDirectory() && !sk.isSymbolicLink()) continue;
          if (!existsSync(join(plSkillsDir, sk.name, "SKILL.md"))) continue;
          if (canonicalNames.has(sk.name)) dups.push(sk.name);
        }
        if (dups.length > 0) {
          issues.push({
            severity: "warn",
            code: "COPILOT_PLUGIN_DUPLICATE",
            harness: "github-copilot",
            path: join(mpDir, pl.name),
            message: `GitHub Copilot plugin "${pl.name}@${mp.name}" duplicates canonical ~/.agents/skills: ${dups.sort().join(", ")}`,
            fix: `Run "copilot plugin uninstall ${pl.name}@${mp.name}" (Copilot reads ~/.agents/skills natively).`,
          });
        }
      }
    }
  }

  // 5. Broken hook binaries in Claude settings.json and Codex hooks.json
  scanBrokenHookPaths(join(paths.claudeDir, "settings.json"), "claude-code", paths.home, issues);
  scanBrokenHookPaths(join(paths.codexDir, "hooks.json"), "codex", paths.home, issues);

  // 6. Stale Claude plugin caches
  scanStaleClaudeCaches(paths.claudeDir, issues);

  // 7. Hermes external_dirs check
  const hermesConfig = join(paths.hermesDir, "config.yaml");
  if (existsSync(hermesConfig)) {
    const content = readFileSync(hermesConfig, "utf8");
    if (!content.includes(paths.canonicalSkillsDir) && !content.includes("~/.agents/skills")) {
      issues.push({
        severity: "warn",
        code: "HERMES_MISSING_EXTERNAL_DIR",
        harness: "hermes",
        path: hermesConfig,
        message: `Hermes config.yaml does not list ${paths.canonicalSkillsDir} in skills.external_dirs.`,
        fix: `Run "sksync sync" with "hermes" enabled in config.json.`,
      });
    }
  }

  // 7b. Antigravity global skills.json + plugins.json overlap check
  const agySkillsJson = join(paths.antigravityConfigDir, "skills.json");
  const agyPluginsJson = join(paths.antigravityConfigDir, "plugins.json");
  if (existsSync(agySkillsJson) || existsSync(paths.antigravityDir)) {
    let hasCanonical = false;
    const excludedNames = new Set<string>();
    if (existsSync(agySkillsJson)) {
      try {
        const parsed = JSON.parse(readFileSync(agySkillsJson, "utf8")) as {
          entries?: Array<{ path?: unknown; exclude?: unknown }>;
        };
        if (Array.isArray(parsed.entries)) {
          for (const entry of parsed.entries) {
            if (typeof entry?.path !== "string") continue;
            const expanded = entry.path.startsWith("~/")
              ? resolve(paths.home, entry.path.slice(2))
              : resolve(entry.path);
            if (expanded === resolve(paths.canonicalSkillsDir)) {
              hasCanonical = true;
              if (Array.isArray(entry.exclude)) {
                for (const ex of entry.exclude) {
                  if (typeof ex === "string") excludedNames.add(ex);
                }
              }
            }
          }
        }
      } catch {
        // Reported by warning below
      }
    }
    if (!hasCanonical) {
      issues.push({
        severity: "warn",
        code: "ANTIGRAVITY_MISSING_SKILLS_ENTRY",
        harness: "antigravity",
        path: agySkillsJson,
        message: `Antigravity skills.json does not list ${paths.canonicalSkillsDir} in entries.`,
        fix: `Run "sksync sync" with "antigravity" enabled in config.json.`,
      });
    }
    if (hasCanonical && existsSync(agyPluginsJson)) {
      try {
        const parsedPlugins = JSON.parse(readFileSync(agyPluginsJson, "utf8")) as {
          entries?: Array<{ path?: unknown }>;
        };
        for (const entry of parsedPlugins.entries ?? []) {
          if (typeof entry?.path !== "string") continue;
          const pluginDir = entry.path.startsWith("~/")
            ? resolve(paths.home, entry.path.slice(2))
            : resolve(entry.path);
          const pluginSkillsDir = join(pluginDir, "skills");
          if (!existsSync(pluginSkillsDir)) continue;
          for (const sub of readdirSync(pluginSkillsDir, { withFileTypes: true })) {
            if (!sub.isDirectory() && !sub.isSymbolicLink()) continue;
            if (!existsSync(join(pluginSkillsDir, sub.name, "SKILL.md"))) continue;
            if (canonicalNames.has(sub.name) && !excludedNames.has(sub.name)) {
              issues.push({
                severity: "warn",
                code: "ANTIGRAVITY_PLUGIN_DUPLICATE",
                harness: "antigravity",
                path: agySkillsJson,
                message: `Skill "${sub.name}" is loaded by Antigravity plugin "${pluginDir}" AND ~/.agents/skills without being excluded in skills.json.`,
                fix: `Run "sksync sync" or add "${sub.name}" to exclude on the ~/.agents/skills entry in ${agySkillsJson}.`,
              });
            }
          }
        }
      } catch {
        // Ignore unparseable user plugins.json
      }
    }
  }

  // 8. Optional project-scope checks when run inside a repository with .sksync.json
  if (projectRoot && existsSync(join(projectRoot, ".sksync.json"))) {
    const projectPaths = resolveProjectPaths(projectRoot);
    scanBrokenSymlinks(projectPaths.canonicalSkillsDir, "project", issues);
    scanBrokenSymlinks(projectPaths.claudeSkillsDir, "project:claude-code", issues);
    scanBrokenSymlinks(projectPaths.cursorSkillsDir, "project:cursor", issues);

    if (existsSync(projectPaths.canonicalSkillsDir)) {
      for (const entry of readdirSync(projectPaths.canonicalSkillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
        const skillPath = join(projectPaths.canonicalSkillsDir, entry.name);
        if (!existsSync(join(skillPath, "SKILL.md"))) continue;

        if (canonicalNames.has(entry.name)) {
          issues.push({
            severity: "warn",
            code: "PROJECT_GLOBAL_DUPLICATE",
            harness: "project",
            path: skillPath,
            message: `Skill "${entry.name}" exists in BOTH project (.agents/skills) and global (~/.agents/skills).`,
            fix: `Keep it in one scope only (remove from global config or project .sksync.json).`,
          });
        }

        // Warn if a sksync-managed absolute symlink is accidentally tracked in Git
        try {
          if (lstatSync(skillPath).isSymbolicLink()) {
            const rawTarget = readlinkSync(skillPath);
            if (rawTarget.startsWith(paths.dataDir)) {
              const rel = relative(projectPaths.projectRoot, skillPath);
              const tracked = execFileSync("git", ["ls-files", "--", rel], {
                cwd: projectPaths.projectRoot,
                env,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "ignore"],
              }).trim();
              if (tracked) {
                issues.push({
                  severity: "warn",
                  code: "MANAGED_SYMLINK_TRACKED",
                  harness: "project",
                  path: skillPath,
                  message: `sksync-managed symlink "${rel}" is tracked in Git (points to a local machine path).`,
                  fix: `Run "git rm --cached ${rel}" and re-run "sksync sync -p" to keep it gitignored.`,
                });
              }
            }
          }
        } catch {
          // Non-fatal outside readable git index
        }
      }
    }
  }

  // 8b. Portability checks on global lockfile and managed global sources present in the local store
  if (existsSync(paths.lockPath)) {
    try {
      const lock = JSON.parse(readFileSync(paths.lockPath, "utf8")) as Partial<SksyncLockfile>;
      const machinePathRe = /(^|\/)(Users|home)\/|^[A-Za-z]:\\|^file:\/\//i;
      const nonPortableReasons: string[] = [];
      if (lock.version === 1) {
        nonPortableReasons.push("legacy schema version 1");
      }
      for (const [alias, rawRec] of Object.entries(lock.sources ?? {})) {
        const rec = rawRec as LockSourceEntry | undefined;
        if (!rec || typeof rec.repo !== "string" || typeof rec.commit !== "string") continue;
        if (typeof rec.localPath === "string") {
          nonPortableReasons.push(`${alias}: localPath`);
        }
        if (machinePathRe.test(rec.repo) || (typeof rec.url === "string" && machinePathRe.test(rec.url))) {
          nonPortableReasons.push(`${alias}: machine-specific path/URL`);
        }
        const resolvedPath = resolveLockLocalPath(rec, paths, { baseDir: dirname(paths.lockPath) });
        if (!resolvedPath) continue;
        // Skip duplicate skill-hygiene checks already covered on canonical ~/.agents/skills
        for (const issue of validateMarketplaceRepo(resolvedPath, `source:${alias}`)) {
          if (
            issue.code === "SKILL_ONLY_PLUGIN" ||
            issue.code === "NON_PORTABLE_COMMANDS" ||
            issue.code === "HOOK_PATH_NOT_PORTABLE" ||
            issue.code === "PLUGIN_ROOT_DOT"
          ) {
            issues.push(issue);
          }
        }
      }
      if (nonPortableReasons.length > 0) {
        issues.push({
          severity: "warn",
          code: "LOCKFILE_NON_PORTABLE",
          harness: "sksync",
          path: paths.lockPath,
          message: `Lockfile contains non-portable machine state (${nonPortableReasons.join(", ")}).`,
          fix: `Run "sksync sync" to migrate to portable v2 lockfile format.`,
        });
      }
    } catch {
      // Ignore unreadable lockfile in doctor
    }
  }

  const estimatedPromptTokens = Math.ceil(totalDescChars / 4);
  if (estimatedPromptTokens > 4000) {
    issues.push({
      severity: "warn",
      code: "PROMPT_BUDGET_HIGH",
      harness: "canonical",
      message: `Canonical skills metadata is ~${estimatedPromptTokens} tokens (${canonicalNames.size} skills), exceeding a 200k 2% budget (4,000 tokens).`,
      fix: "Trim descriptions, exclude unused skills, or split heavy packs into optional profiles.",
    });
  }

  return {
    canonicalSkillCount: canonicalNames.size,
    estimatedPromptTokens,
    issues,
  };
}
