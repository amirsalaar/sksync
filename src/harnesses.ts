import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { reconcileHarnessSymlinks, type LinkChange } from "./linker";
import type { ProjectPaths, RuntimePaths } from "./paths";
import type { HarnessName, ResolvedClaudePlugin, SksyncState } from "./types";

export type HarnessSyncResult = {
  harness: HarnessName;
  status: "synced" | "native" | "skipped";
  notes: string[];
  linkChanges: LinkChange[];
};

/**
 * Explicit project-scope capabilities to prevent double-discovery and stray folders in user repos.
 */
export const PROJECT_HARNESS_CAPABILITIES: Record<
  HarnessName,
  { supportsProject: boolean; readsAgentsSkillsNatively: boolean }
> = {
  codex: { supportsProject: true, readsAgentsSkillsNatively: true },
  pi: { supportsProject: true, readsAgentsSkillsNatively: true },
  opencode: { supportsProject: true, readsAgentsSkillsNatively: true },
  antigravity: { supportsProject: true, readsAgentsSkillsNatively: true },
  "claude-code": { supportsProject: true, readsAgentsSkillsNatively: false },
  cursor: { supportsProject: true, readsAgentsSkillsNatively: false },
  hermes: { supportsProject: false, readsAgentsSkillsNatively: false },
};

function commandExists(bin: string, env: NodeJS.ProcessEnv): boolean {
  try {
    execFileSync("which", [bin], { env, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Inspect enabled Claude Code plugins from live ~/.claude/settings.json (and optional project .claude/settings.json)
 * plus installed_plugins.json and `claude plugin list --json` to collect all skill names already provided by plugins.
 */
export function getClaudePluginDeliveredSkills(
  claudeDir: string,
  env: NodeJS.ProcessEnv = process.env,
  projectClaudeDir?: string,
): Set<string> {
  const delivered = new Set<string>();
  const pluginDirs = new Set<string>();

  const installedPath = join(claudeDir, "plugins", "installed_plugins.json");
  const settingsPaths = [join(claudeDir, "settings.json")];
  if (projectClaudeDir) settingsPaths.push(join(projectClaudeDir, "settings.json"));

  if (existsSync(installedPath)) {
    try {
      const installed = JSON.parse(readFileSync(installedPath, "utf8")) as unknown;
      if (isRecord(installed) && isRecord(installed.plugins)) {
        for (const settingsPath of settingsPaths) {
          if (!existsSync(settingsPath)) continue;
          const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
          if (!isRecord(settings) || !isRecord(settings.enabledPlugins)) continue;
          for (const [pluginId, enabled] of Object.entries(settings.enabledPlugins)) {
            if (enabled !== true) continue;
            const records = installed.plugins[pluginId];
            if (!Array.isArray(records)) continue;
            for (const rec of records) {
              if (isRecord(rec) && typeof rec.installPath === "string" && existsSync(rec.installPath)) {
                pluginDirs.add(rec.installPath);
              }
            }
          }
        }
      }
    } catch {
      // Fall through to CLI fallback
    }
  }

  if (commandExists("claude", env)) {
    try {
      const raw = execFileSync("claude", ["plugin", "list", "--json"], {
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
      });
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!isRecord(item) || item.enabled !== true) continue;
          const dir =
            (typeof item.readFromFolder === "string" && item.readFromFolder) ||
            (typeof item.installPath === "string" && item.installPath) ||
            null;
          if (dir && existsSync(dir)) pluginDirs.add(dir);
        }
      }
    } catch {
      // Non-fatal if Claude CLI is offline or unsupported
    }
  }

  for (const dir of pluginDirs) {
    for (const candidate of [join(dir, "skills"), join(dir, ".claude", "skills")]) {
      if (!existsSync(candidate)) continue;
      for (const entry of readdirSync(candidate, { withFileTypes: true })) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        if (existsSync(join(candidate, entry.name, "SKILL.md"))) {
          delivered.add(entry.name);
        }
      }
    }
  }

  return delivered;
}

export function collectCanonicalSkillPaths(
  canonicalDir: string,
  managedNames: ReadonlySet<string>,
  includeExternal: boolean,
): Map<string, string> {
  const result = new Map<string, string>();
  if (!existsSync(canonicalDir)) return result;

  for (const entry of readdirSync(canonicalDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
    if (!includeExternal && !managedNames.has(entry.name)) continue;
    const skillDir = join(canonicalDir, entry.name);
    if (!existsSync(join(skillDir, "SKILL.md"))) continue;
    result.set(entry.name, skillDir);
  }
  return result;
}

function syncClaudePlugins(
  plugins: readonly ResolvedClaudePlugin[],
  scope: "user" | "project",
  cwd: string | undefined,
  dryRun: boolean,
  env: NodeJS.ProcessEnv,
  notes: string[],
): void {
  if (plugins.length === 0) return;
  if (!commandExists("claude", env)) {
    notes.push("claude CLI not found; skipped native Claude plugin installation.");
    return;
  }

  const marketplaces = new Set(plugins.map((p) => p.marketplaceSource));
  for (const source of marketplaces) {
    if (dryRun) {
      notes.push(`[dry-run] claude plugin marketplace add ${source}`);
    } else {
      try {
        execFileSync("claude", ["plugin", "marketplace", "add", source], {
          cwd,
          env,
          stdio: "ignore",
          timeout: 30_000,
        });
      } catch {
        // Marketplace may already be registered
      }
    }
  }

  for (const plugin of plugins) {
    const selector = `${plugin.pluginName}@${plugin.marketplaceName}`;
    const args = ["plugin", "install", selector];
    if (scope === "project") args.push("--scope", "project");
    if (dryRun) {
      notes.push(`[dry-run] claude ${args.join(" ")}`);
    } else {
      try {
        execFileSync("claude", args, {
          cwd,
          env,
          stdio: "ignore",
          timeout: 30_000,
        });
        notes.push(`ensured Claude plugin (${scope}): ${selector}`);
      } catch {
        notes.push(`warning: failed to install Claude plugin (${scope}) ${selector}`);
      }
    }
  }
}

function syncHermesExternalDirs(
  paths: RuntimePaths,
  dryRun: boolean,
  env: NodeJS.ProcessEnv,
  notes: string[],
): void {
  const configYaml = join(paths.hermesDir, "config.yaml");
  const canonical = paths.canonicalSkillsDir;

  if (!commandExists("hermes", env)) {
    if (existsSync(configYaml)) {
      const content = readFileSync(configYaml, "utf8");
      if (content.includes(canonical) || content.includes("~/.agents/skills")) {
        notes.push("Hermes config.yaml already includes ~/.agents/skills (hermes CLI not on PATH).");
      } else {
        notes.push(`hermes CLI not found; add "${canonical}" to skills.external_dirs in ${configYaml}.`);
      }
    } else {
      notes.push("Hermes not installed; skipped.");
    }
    return;
  }

  let current = "";
  try {
    current = execFileSync("hermes", ["config", "get", "skills.external_dirs"], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    }).trim();
  } catch {
    current = "";
  }

  if (current.includes(canonical) || current.includes("~/.agents/skills")) {
    notes.push("Hermes already reads ~/.agents/skills via skills.external_dirs (default skills preserved).");
    return;
  }

  if (current === "" || current === "[]" || current === "null" || current === "None") {
    if (dryRun) {
      notes.push(`[dry-run] hermes config set skills.external_dirs '["${canonical}"]'`);
    } else {
      execFileSync("hermes", ["config", "set", "skills.external_dirs", JSON.stringify([canonical])], {
        env,
        stdio: "ignore",
        timeout: 15_000,
      });
      notes.push(`configured Hermes skills.external_dirs -> ["${canonical}"] (default skills preserved).`);
    }
  } else {
    notes.push(
      `Hermes has custom skills.external_dirs (${current}); preserved existing list. Ensure "${canonical}" is included.`,
    );
  }
}

export function projectToHarnesses(options: {
  harnesses: readonly HarnessName[];
  paths: RuntimePaths;
  managedSkillNames: ReadonlySet<string>;
  includeExternalSkills: boolean;
  claudePlugins: readonly ResolvedClaudePlugin[];
  state: SksyncState;
  dryRun: boolean;
  env?: NodeJS.ProcessEnv;
}): HarnessSyncResult[] {
  const {
    harnesses,
    paths,
    managedSkillNames,
    includeExternalSkills,
    claudePlugins,
    state,
    dryRun,
  } = options;
  const env = options.env ?? process.env;

  const canonicalSkills = collectCanonicalSkillPaths(
    paths.canonicalSkillsDir,
    managedSkillNames,
    includeExternalSkills,
  );
  if (dryRun) {
    for (const name of managedSkillNames) {
      if (!canonicalSkills.has(name)) {
        canonicalSkills.set(name, join(paths.canonicalSkillsDir, name));
      }
    }
  }

  const results: HarnessSyncResult[] = [];

  for (const harness of harnesses) {
    if (harness === "codex") {
      results.push({
        harness,
        status: "native",
        notes: [`Codex reads ${paths.canonicalSkillsDir} natively (${canonicalSkills.size} skills).`],
        linkChanges: [],
      });
      continue;
    }

    if (harness === "pi") {
      results.push({
        harness,
        status: "native",
        notes: [`Pi reads ${paths.canonicalSkillsDir} natively (${canonicalSkills.size} skills).`],
        linkChanges: [],
      });
      continue;
    }

    if (harness === "hermes") {
      const notes: string[] = [];
      syncHermesExternalDirs(paths, dryRun, env, notes);
      results.push({
        harness,
        status: "synced",
        notes,
        linkChanges: [],
      });
      continue;
    }

    if (harness === "claude-code") {
      const notes: string[] = [];
      syncClaudePlugins(claudePlugins, "user", undefined, dryRun, env, notes);

      const pluginOwnedSkills = getClaudePluginDeliveredSkills(paths.claudeDir, env);
      for (const cp of claudePlugins) {
        for (const s of cp.skillNames) pluginOwnedSkills.add(s);
      }

      const desiredClaudeLinks = new Map<string, string>();
      let skippedPluginDups = 0;
      for (const [name, target] of canonicalSkills.entries()) {
        if (pluginOwnedSkills.has(name)) {
          skippedPluginDups++;
          const existingLink = join(paths.claudeSkillsDir, name);
          try {
            if (lstatSync(existingLink).isSymbolicLink()) {
              const resolvedExisting = resolve(dirname(existingLink), readlinkSync(existingLink));
              if (resolvedExisting === resolve(target)) {
                if (!dryRun) unlinkSync(existingLink);
                notes.push(`deduped Claude symlink ${name} (already delivered by enabled Claude plugin).`);
              }
            }
          } catch {
            // Link does not exist
          }
          continue;
        }
        desiredClaudeLinks.set(name, target);
      }

      const { nextManaged, changes } = reconcileHarnessSymlinks({
        harnessSkillsDir: paths.claudeSkillsDir,
        desiredLinks: desiredClaudeLinks,
        previousManaged: state.harnessLinks["claude-code"] ?? {},
        dryRun,
      });
      state.harnessLinks["claude-code"] = nextManaged;

      if (skippedPluginDups > 0) {
        notes.push(`auto-skipped ${skippedPluginDups} skill(s) already provided by enabled Claude plugins.`);
      }
      results.push({
        harness,
        status: "synced",
        notes,
        linkChanges: changes,
      });
      continue;
    }

    if (harness === "antigravity") {
      const skillsJsonPath = join(paths.antigravityConfigDir, "skills.json");
      let configObj: Record<string, unknown> = { entries: [] };
      if (existsSync(skillsJsonPath)) {
        try {
          const parsed = JSON.parse(readFileSync(skillsJsonPath, "utf8")) as unknown;
          if (isRecord(parsed)) configObj = parsed;
        } catch {
          results.push({
            harness,
            status: "skipped",
            notes: [`could not parse existing ${skillsJsonPath}; left untouched.`],
            linkChanges: [],
          });
          continue;
        }
      }
      const existingEntries = Array.isArray(configObj.entries) ? configObj.entries : [];
      const alreadyConfigured = existingEntries.some((entry) => {
        if (!isRecord(entry) || typeof entry.path !== "string") return false;
        const expanded = entry.path.startsWith("~/")
          ? resolve(paths.home, entry.path.slice(2))
          : resolve(entry.path);
        return expanded === resolve(paths.canonicalSkillsDir);
      });

      if (alreadyConfigured) {
        results.push({
          harness,
          status: "synced",
          notes: [`Antigravity already lists ${paths.canonicalSkillsDir} in ${skillsJsonPath}.`],
          linkChanges: [],
        });
        continue;
      }

      const nextEntries = [...existingEntries, { path: paths.canonicalSkillsDir }];
      const nextConfig = { ...configObj, entries: nextEntries };
      if (dryRun) {
        results.push({
          harness,
          status: "synced",
          notes: [`[dry-run] add ${paths.canonicalSkillsDir} to ${skillsJsonPath}.`],
          linkChanges: [],
        });
      } else {
        mkdirSync(paths.antigravityConfigDir, { recursive: true });
        writeFileSync(skillsJsonPath, `${JSON.stringify(nextConfig, null, 2)}\n`, "utf8");
        results.push({
          harness,
          status: "synced",
          notes: [`added ${paths.canonicalSkillsDir} to ${skillsJsonPath}.`],
          linkChanges: [],
        });
      }
      continue;
    }

    if (harness === "cursor" || harness === "opencode") {
      const targetDir = harness === "cursor" ? paths.cursorSkillsDir : paths.opencodeSkillsDir;
      const { nextManaged, changes } = reconcileHarnessSymlinks({
        harnessSkillsDir: targetDir,
        desiredLinks: canonicalSkills,
        previousManaged: state.harnessLinks[harness] ?? {},
        dryRun,
      });
      state.harnessLinks[harness] = nextManaged;
      results.push({
        harness,
        status: "synced",
        notes: [`projected ${canonicalSkills.size} skill symlink(s) to ${targetDir}.`],
        linkChanges: changes,
      });
    }
  }

  return results;
}

/**
 * Project project-scoped skills using explicit harness capabilities:
 * - Codex, Pi, OpenCode read `<repo>/.agents/skills/` natively (no duplicate symlinks created).
 * - Claude Code and Cursor receive portable relative symlinks (`../../.agents/skills/<skill>`).
 * - Hermes is global-only; skipped without creating unused `.hermes/skills/` folders.
 */
export function projectToProjectHarnesses(options: {
  harnesses: readonly HarnessName[];
  globalPaths: RuntimePaths;
  projectPaths: ProjectPaths;
  managedSkillNames: ReadonlySet<string>;
  claudePlugins: readonly ResolvedClaudePlugin[];
  state: SksyncState;
  dryRun: boolean;
  env?: NodeJS.ProcessEnv;
}): { results: HarnessSyncResult[]; managedRelPaths: string[] } {
  const {
    harnesses,
    globalPaths,
    projectPaths,
    managedSkillNames,
    claudePlugins,
    state,
    dryRun,
  } = options;
  const env = options.env ?? process.env;

  const projectSkills = new Map<string, string>();
  for (const name of managedSkillNames) {
    projectSkills.set(name, join(projectPaths.canonicalSkillsDir, name));
  }

  const managedRelPaths: string[] = [".sksync.state.json"];
  for (const name of managedSkillNames) {
    managedRelPaths.push(relative(projectPaths.projectRoot, join(projectPaths.canonicalSkillsDir, name)));
  }

  const results: HarnessSyncResult[] = [];
  for (const harness of harnesses) {
    const cap = PROJECT_HARNESS_CAPABILITIES[harness];
    if (!cap.supportsProject) {
      results.push({
        harness,
        status: "skipped",
        notes: [`${harness} is global-only; skipped creating project-local folder.`],
        linkChanges: [],
      });
      continue;
    }

    if (cap.readsAgentsSkillsNatively) {
      results.push({
        harness,
        status: "native",
        notes: [`${harness} reads .agents/skills natively (${projectSkills.size} managed skill(s)).`],
        linkChanges: [],
      });
      continue;
    }

    if (harness === "claude-code") {
      const notes: string[] = [];
      syncClaudePlugins(claudePlugins, "project", projectPaths.projectRoot, dryRun, env, notes);

      const pluginOwnedSkills = getClaudePluginDeliveredSkills(
        globalPaths.claudeDir,
        env,
        projectPaths.claudeDir,
      );
      for (const cp of claudePlugins) {
        for (const s of cp.skillNames) pluginOwnedSkills.add(s);
      }

      const desiredClaudeLinks = new Map<string, string>();
      let skippedPluginDups = 0;
      for (const [name, target] of projectSkills.entries()) {
        if (pluginOwnedSkills.has(name)) {
          skippedPluginDups++;
          continue;
        }
        desiredClaudeLinks.set(name, target);
      }

      const { nextManaged, changes } = reconcileHarnessSymlinks({
        harnessSkillsDir: projectPaths.claudeSkillsDir,
        desiredLinks: desiredClaudeLinks,
        previousManaged: state.harnessLinks["claude-code"] ?? {},
        relativeTargets: true,
        dryRun,
      });
      state.harnessLinks["claude-code"] = nextManaged;

      for (const name of Object.keys(nextManaged)) {
        managedRelPaths.push(relative(projectPaths.projectRoot, join(projectPaths.claudeSkillsDir, name)));
      }
      if (skippedPluginDups > 0) {
        notes.push(`auto-skipped ${skippedPluginDups} skill(s) already provided by enabled Claude plugins.`);
      }
      results.push({
        harness,
        status: "synced",
        notes,
        linkChanges: changes,
      });
      continue;
    }

    if (harness === "cursor") {
      const { nextManaged, changes } = reconcileHarnessSymlinks({
        harnessSkillsDir: projectPaths.cursorSkillsDir,
        desiredLinks: projectSkills,
        previousManaged: state.harnessLinks.cursor ?? {},
        relativeTargets: true,
        dryRun,
      });
      state.harnessLinks.cursor = nextManaged;
      for (const name of Object.keys(nextManaged)) {
        managedRelPaths.push(relative(projectPaths.projectRoot, join(projectPaths.cursorSkillsDir, name)));
      }
      results.push({
        harness,
        status: "synced",
        notes: [`projected ${projectSkills.size} relative symlink(s) to .cursor/skills.`],
        linkChanges: changes,
      });
    }
  }

  return { results, managedRelPaths };
}

export function detectInstalledHarnesses(
  paths: RuntimePaths,
  env: NodeJS.ProcessEnv = process.env,
): HarnessName[] {
  const detected: HarnessName[] = [];
  if (commandExists("codex", env) || existsSync(paths.codexDir)) detected.push("codex");
  if (commandExists("claude", env) || existsSync(paths.claudeDir)) detected.push("claude-code");
  if (commandExists("pi", env) || existsSync(paths.piAgentDir)) detected.push("pi");
  if (commandExists("hermes", env) || existsSync(paths.hermesDir)) detected.push("hermes");
  if (existsSync(dirname(paths.cursorSkillsDir))) detected.push("cursor");
  if (existsSync(dirname(paths.opencodeSkillsDir))) detected.push("opencode");
  if (existsSync(paths.antigravityDir) || existsSync(paths.antigravityConfigDir)) {
    detected.push("antigravity");
  }
  return detected.length > 0 ? detected : ["codex", "claude-code"];
}
