import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { reconcileHarnessSymlinks, type LinkChange } from "./linker";
import type { ProjectPaths, RuntimePaths } from "./paths";
import type {
  HarnessName,
  ResolvedAntigravityPlugin,
  ResolvedClaudePlugin,
  ResolvedCodexPlugin,
  SksyncState,
} from "./types";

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
  "github-copilot": { supportsProject: true, readsAgentsSkillsNatively: true },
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

function expandConfigPath(rawPath: string, homeDir: string): string {
  return rawPath.startsWith("~/") ? resolve(homeDir, rawPath.slice(2)) : resolve(rawPath);
}

/**
 * Sync Antigravity native plugins into plugins.json and exclude their skills from
 * the matching skills.json entry so Antigravity loads each skill exactly once.
 */
function syncAntigravityPluginsAndSkills(options: {
  configDir: string;
  canonicalSkillsDir: string;
  homeDir: string;
  plugins: readonly ResolvedAntigravityPlugin[];
  state: SksyncState;
  dryRun: boolean;
  includeCanonicalEntry: boolean;
}): { notes: string[]; managedFiles: string[] } {
  const { configDir, canonicalSkillsDir, homeDir, plugins, state, dryRun, includeCanonicalEntry } = options;
  const notes: string[] = [];
  const managedFiles: string[] = [];
  const pluginsJsonPath = join(configDir, "plugins.json");
  const skillsJsonPath = join(configDir, "skills.json");

  const prevManaged = new Set(state.antigravityPluginPaths ?? []);
  const nextManagedPaths = [...new Set(plugins.map((p) => resolve(p.dirPath)))].sort();
  const nextManagedSet = new Set(nextManagedPaths);
  const excludedSkillNames = [...new Set(plugins.flatMap((p) => p.skillNames))].sort();

  // 1. Update plugins.json (only write if there are active plugins or previously-managed entries to prune)
  if (nextManagedPaths.length > 0 || prevManaged.size > 0) {
    let pluginsObj: Record<string, unknown> = { entries: [] };
    let parseOk = true;
    if (existsSync(pluginsJsonPath)) {
      try {
        const parsed = JSON.parse(readFileSync(pluginsJsonPath, "utf8")) as unknown;
        if (isRecord(parsed)) pluginsObj = parsed;
      } catch {
        parseOk = false;
        notes.push(`could not parse existing ${pluginsJsonPath}; left untouched.`);
      }
    }
    if (parseOk) {
      const existingEntries = Array.isArray(pluginsObj.entries) ? pluginsObj.entries : [];
      const retainedEntries = existingEntries.filter((entry) => {
        if (!isRecord(entry) || typeof entry.path !== "string") return true;
        const expanded = expandConfigPath(entry.path, homeDir);
        if (prevManaged.has(expanded) && !nextManagedSet.has(expanded)) return false;
        if (nextManagedSet.has(expanded)) return false;
        return true;
      });
      const updatedEntries = [
        ...retainedEntries,
        ...nextManagedPaths.map((p) => ({ path: p })),
      ];
      const nextPluginsObj = { ...pluginsObj, entries: updatedEntries };
      if (dryRun) {
        notes.push(
          `[dry-run] update ${pluginsJsonPath} (${nextManagedPaths.length} managed plugin(s)).`,
        );
      } else {
        mkdirSync(configDir, { recursive: true });
        writeFileSync(pluginsJsonPath, `${JSON.stringify(nextPluginsObj, null, 2)}\n`, "utf8");
        notes.push(
          `synced ${nextManagedPaths.length} native Antigravity plugin(s) in ${pluginsJsonPath}.`,
        );
        if (nextManagedPaths.length > 0) managedFiles.push(pluginsJsonPath);
      }
      state.antigravityPluginPaths = nextManagedPaths;
    }
  }

  // 2. Update skills.json with canonicalSkillsDir entry + exact exclude list for plugin-owned skills
  const needsSkillsJson = includeCanonicalEntry || excludedSkillNames.length > 0 || existsSync(skillsJsonPath);
  if (needsSkillsJson) {
    let skillsObj: Record<string, unknown> = { entries: [] };
    if (existsSync(skillsJsonPath)) {
      try {
        const parsed = JSON.parse(readFileSync(skillsJsonPath, "utf8")) as unknown;
        if (isRecord(parsed)) skillsObj = parsed;
      } catch {
        notes.push(`could not parse existing ${skillsJsonPath}; left untouched.`);
        return { notes, managedFiles };
      }
    }

    const existingEntries = Array.isArray(skillsObj.entries) ? skillsObj.entries : [];
    const targetResolved = canonicalSkillsDir.startsWith("./")
      ? resolve(configDir, canonicalSkillsDir)
      : expandConfigPath(canonicalSkillsDir, homeDir);
    let foundIdx = -1;
    for (let i = 0; i < existingEntries.length; i++) {
      const entry = existingEntries[i];
      if (!isRecord(entry) || typeof entry.path !== "string") continue;
      const expandedEntry = entry.path.startsWith("~/")
        ? resolve(homeDir, entry.path.slice(2))
        : resolve(configDir, entry.path);
      if (expandedEntry === targetResolved) {
        foundIdx = i;
        break;
      }
    }

    const nextEntries = [...existingEntries];
    const desiredEntry: Record<string, unknown> =
      foundIdx >= 0 && isRecord(existingEntries[foundIdx])
        ? { ...(existingEntries[foundIdx] as Record<string, unknown>), path: canonicalSkillsDir }
        : { path: canonicalSkillsDir };

    if (excludedSkillNames.length > 0) {
      desiredEntry.exclude = excludedSkillNames;
    } else {
      delete desiredEntry.exclude;
    }

    const prevSerialized = JSON.stringify(skillsObj);
    if (foundIdx >= 0) {
      nextEntries[foundIdx] = desiredEntry;
    } else if (includeCanonicalEntry) {
      nextEntries.push(desiredEntry);
    }
    const nextSkillsObj = { ...skillsObj, entries: nextEntries };
    const changed = JSON.stringify(nextSkillsObj) !== prevSerialized;

    if (!changed) {
      notes.push(`Antigravity skills.json already up to date (${skillsJsonPath}).`);
    } else if (dryRun) {
      notes.push(
        `[dry-run] update ${skillsJsonPath}${excludedSkillNames.length > 0 ? ` (exclude ${excludedSkillNames.length} plugin-owned skill(s))` : ""}.`,
      );
    } else {
      mkdirSync(configDir, { recursive: true });
      writeFileSync(skillsJsonPath, `${JSON.stringify(nextSkillsObj, null, 2)}\n`, "utf8");
      notes.push(
        `updated ${skillsJsonPath}${excludedSkillNames.length > 0 ? ` (excluded ${excludedSkillNames.length} plugin-owned skill(s) to prevent duplicates)` : ""}.`,
      );
    }
  }

  return { notes, managedFiles };
}

function readClaudePluginState(
  claudeDir: string,
  scope: "user" | "project",
  projectClaudeDir?: string,
): { marketplaces: Set<string>; installedAndEnabled: Set<string> } {
  const marketplaces = new Set<string>();
  const installed = new Set<string>();
  const installedAndEnabled = new Set<string>();

  const knownPath = join(claudeDir, "plugins", "known_marketplaces.json");
  if (existsSync(knownPath)) {
    try {
      const known = JSON.parse(readFileSync(knownPath, "utf8")) as unknown;
      if (isRecord(known)) {
        for (const name of Object.keys(known)) marketplaces.add(name);
      }
    } catch {
      // Fall back to CLI registration
    }
  }

  const installedPath = join(claudeDir, "plugins", "installed_plugins.json");
  if (existsSync(installedPath)) {
    try {
      const parsed = JSON.parse(readFileSync(installedPath, "utf8")) as unknown;
      if (isRecord(parsed) && isRecord(parsed.plugins)) {
        for (const [id, records] of Object.entries(parsed.plugins)) {
          if (
            Array.isArray(records) &&
            records.some(
              (r) => isRecord(r) && typeof r.installPath === "string" && existsSync(r.installPath),
            )
          ) {
            installed.add(id);
          }
        }
      }
    } catch {
      // Fall back to CLI install
    }
  }

  const settingsPath =
    scope === "project" && projectClaudeDir
      ? join(projectClaudeDir, "settings.json")
      : join(claudeDir, "settings.json");
  if (existsSync(settingsPath)) {
    try {
      const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
      if (isRecord(settings) && isRecord(settings.enabledPlugins)) {
        for (const [id, enabled] of Object.entries(settings.enabledPlugins)) {
          if (enabled === true && installed.has(id)) {
            installedAndEnabled.add(id);
          }
        }
      }
    } catch {
      // Fall back to CLI install
    }
  }

  return { marketplaces, installedAndEnabled };
}

export function readCodexPluginState(codexDir: string): {
  marketplaces: Set<string>;
  installedAndEnabled: Set<string>;
} {
  const marketplaces = new Set<string>();
  const installedAndEnabled = new Set<string>();
  const configTomlPath = join(codexDir, "config.toml");
  if (!existsSync(configTomlPath)) {
    return { marketplaces, installedAndEnabled };
  }

  let currentPlugin: string | null = null;
  try {
    const lines = readFileSync(configTomlPath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      const mpMatch = line.match(/^\[marketplaces\.([a-zA-Z0-9._-]+|"[^"]+")\]$/);
      if (mpMatch?.[1]) {
        marketplaces.add(mpMatch[1].replace(/^"|"$/g, ""));
        currentPlugin = null;
        continue;
      }
      const pluginMatch = line.match(/^\[plugins\."([^"]+)"\]$/);
      if (pluginMatch?.[1]) {
        currentPlugin = pluginMatch[1];
        continue;
      }
      if (line.startsWith("[")) {
        currentPlugin = null;
        continue;
      }
      if (currentPlugin && /^enabled\s*=\s*true\b/.test(line)) {
        const atIdx = currentPlugin.lastIndexOf("@");
        if (atIdx > 0) {
          const pluginName = currentPlugin.slice(0, atIdx);
          const marketplace = currentPlugin.slice(atIdx + 1);
          const cacheDir = join(codexDir, "plugins", "cache", marketplace, pluginName);
          if (existsSync(cacheDir)) {
            installedAndEnabled.add(currentPlugin);
          }
        }
      }
    }
  } catch {
    // Fall back to CLI install
  }

  return { marketplaces, installedAndEnabled };
}

function syncCodexPlugins(
  plugins: readonly ResolvedCodexPlugin[],
  codexDir: string,
  dryRun: boolean,
  offline: boolean,
  env: NodeJS.ProcessEnv,
  notes: string[],
): void {
  if (plugins.length === 0) return;

  const current = readCodexPluginState(codexDir);
  const missingMarketplaces = new Map<string, string>();
  const pendingPlugins: ResolvedCodexPlugin[] = [];

  for (const plugin of plugins) {
    const selector = `${plugin.pluginName}@${plugin.marketplaceName}`;
    if (current.installedAndEnabled.has(selector)) {
      notes.push(`Codex plugin already installed: ${selector}`);
    } else {
      pendingPlugins.push(plugin);
      if (!current.marketplaces.has(plugin.marketplaceName)) {
        missingMarketplaces.set(plugin.marketplaceName, plugin.marketplaceSource);
      }
    }
    if (plugin.skillNames.length > 0) {
      notes.push(
        `note: Codex has no skills.json exclude filter; "${plugin.pluginName}" also exposes [${plugin.skillNames.join(", ")}].`,
      );
    }
  }

  if (pendingPlugins.length === 0) return;
  if (offline) {
    notes.push(
      `offline: skipped installing ${pendingPlugins.length} missing Codex plugin(s).`,
    );
    return;
  }
  if (!commandExists("codex", env)) {
    notes.push("codex CLI not found; skipped native Codex plugin installation.");
    return;
  }

  for (const source of missingMarketplaces.values()) {
    if (dryRun) {
      notes.push(`[dry-run] codex plugin marketplace add ${source}`);
    } else {
      try {
        execFileSync("codex", ["plugin", "marketplace", "add", source], {
          env,
          stdio: "ignore",
          timeout: 30_000,
        });
      } catch {
        // Already added or failed; proceed to add attempt
      }
    }
  }

  for (const plugin of pendingPlugins) {
    const selector = `${plugin.pluginName}@${plugin.marketplaceName}`;
    if (dryRun) {
      notes.push(`[dry-run] codex plugin add ${selector}`);
    } else {
      try {
        execFileSync("codex", ["plugin", "add", selector], {
          env,
          stdio: "ignore",
          timeout: 30_000,
        });
        notes.push(`ensured Codex plugin: ${selector}`);
      } catch {
        notes.push(`warning: failed to install Codex plugin ${selector}`);
      }
    }
  }
}

function syncClaudePlugins(
  plugins: readonly ResolvedClaudePlugin[],
  claudeDir: string,
  scope: "user" | "project",
  cwd: string | undefined,
  dryRun: boolean,
  offline: boolean,
  env: NodeJS.ProcessEnv,
  notes: string[],
): Set<string> {
  const activeSelectors = new Set<string>();
  if (plugins.length === 0) return activeSelectors;

  const projectClaudeDir = cwd ? join(cwd, ".claude") : undefined;
  const current = readClaudePluginState(claudeDir, scope, projectClaudeDir);
  const missingMarketplaces = new Map<string, string>();
  const pendingPlugins: ResolvedClaudePlugin[] = [];

  for (const plugin of plugins) {
    const selector = `${plugin.pluginName}@${plugin.marketplaceName}`;
    if (current.installedAndEnabled.has(selector)) {
      activeSelectors.add(selector);
      notes.push(`Claude plugin already installed (${scope}): ${selector}`);
    } else {
      pendingPlugins.push(plugin);
      if (!current.marketplaces.has(plugin.marketplaceName)) {
        missingMarketplaces.set(plugin.marketplaceName, plugin.marketplaceSource);
      }
    }
  }

  if (pendingPlugins.length === 0) return activeSelectors;
  if (offline) {
    notes.push(
      `offline: skipped installing ${pendingPlugins.length} missing Claude plugin(s).`,
    );
    return activeSelectors;
  }
  if (!commandExists("claude", env)) {
    notes.push("claude CLI not found; skipped native Claude plugin installation.");
    return activeSelectors;
  }

  for (const source of missingMarketplaces.values()) {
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

  for (const plugin of pendingPlugins) {
    const selector = `${plugin.pluginName}@${plugin.marketplaceName}`;
    const args = ["plugin", "install", selector];
    if (scope === "project") args.push("--scope", "project");
    if (dryRun) {
      activeSelectors.add(selector);
      notes.push(`[dry-run] claude ${args.join(" ")}`);
    } else {
      try {
        execFileSync("claude", args, {
          cwd,
          env,
          stdio: "ignore",
          timeout: 30_000,
        });
        activeSelectors.add(selector);
        notes.push(`ensured Claude plugin (${scope}): ${selector}`);
      } catch {
        notes.push(`warning: failed to install Claude plugin (${scope}) ${selector}`);
      }
    }
  }
  return activeSelectors;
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
      try {
        execFileSync("hermes", ["config", "set", "skills.external_dirs", JSON.stringify([canonical])], {
          env,
          stdio: "ignore",
          timeout: 15_000,
        });
        notes.push(`configured Hermes skills.external_dirs -> ["${canonical}"] (default skills preserved).`);
      } catch {
        notes.push(
          `warning: failed to update Hermes config; add "${canonical}" to skills.external_dirs in ${configYaml}.`,
        );
      }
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
  antigravityPlugins?: readonly ResolvedAntigravityPlugin[];
  codexPlugins?: readonly ResolvedCodexPlugin[];
  state: SksyncState;
  dryRun: boolean;
  offline?: boolean;
  env?: NodeJS.ProcessEnv;
}): HarnessSyncResult[] {
  const {
    harnesses,
    paths,
    managedSkillNames,
    includeExternalSkills,
    claudePlugins,
    antigravityPlugins = [],
    codexPlugins = [],
    state,
    dryRun,
    offline = false,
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
      const notes: string[] = [];
      if (codexPlugins.length > 0) {
        syncCodexPlugins(codexPlugins, paths.codexDir, dryRun, offline, env, notes);
      }
      notes.push(`Codex reads ${paths.canonicalSkillsDir} natively (${canonicalSkills.size} skills).`);
      results.push({
        harness,
        status: "native",
        notes,
        linkChanges: [],
      });
      continue;
    }

    if (harness === "pi" || harness === "github-copilot") {
      const displayName = harness === "pi" ? "Pi" : "GitHub Copilot";
      results.push({
        harness,
        status: "native",
        notes: [`${displayName} reads ${paths.canonicalSkillsDir} natively (${canonicalSkills.size} skills).`],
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
      const activeClaudeSelectors = syncClaudePlugins(
        claudePlugins,
        paths.claudeDir,
        "user",
        undefined,
        dryRun,
        offline,
        env,
        notes,
      );

      const pluginOwnedSkills = getClaudePluginDeliveredSkills(paths.claudeDir, env);
      for (const cp of claudePlugins) {
        const selector = `${cp.pluginName}@${cp.marketplaceName}`;
        if (!activeClaudeSelectors.has(selector)) continue;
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
      const { notes } = syncAntigravityPluginsAndSkills({
        configDir: paths.antigravityConfigDir,
        canonicalSkillsDir: paths.canonicalSkillsDir,
        homeDir: paths.home,
        plugins: antigravityPlugins,
        state,
        dryRun,
        includeCanonicalEntry: true,
      });
      results.push({
        harness,
        status: "synced",
        notes,
        linkChanges: [],
      });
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
  antigravityPlugins?: readonly ResolvedAntigravityPlugin[];
  codexPlugins?: readonly ResolvedCodexPlugin[];
  state: SksyncState;
  dryRun: boolean;
  offline?: boolean;
  env?: NodeJS.ProcessEnv;
}): { results: HarnessSyncResult[]; managedRelPaths: string[] } {
  const {
    harnesses,
    globalPaths,
    projectPaths,
    managedSkillNames,
    claudePlugins,
    antigravityPlugins = [],
    codexPlugins = [],
    state,
    dryRun,
    offline = false,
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
      if (harness === "antigravity" && (antigravityPlugins.length > 0 || (state.antigravityPluginPaths?.length ?? 0) > 0)) {
        const { notes, managedFiles } = syncAntigravityPluginsAndSkills({
          configDir: join(projectPaths.projectRoot, ".agents"),
          canonicalSkillsDir: "./skills",
          homeDir: globalPaths.home,
          plugins: antigravityPlugins,
          state,
          dryRun,
          includeCanonicalEntry: false,
        });
        for (const f of managedFiles) {
          managedRelPaths.push(relative(projectPaths.projectRoot, f));
        }
        results.push({
          harness,
          status: "synced",
          notes,
          linkChanges: [],
        });
        continue;
      }
      const notes: string[] = [];
      if (harness === "codex" && codexPlugins.length > 0) {
        syncCodexPlugins(codexPlugins, globalPaths.codexDir, dryRun, offline, env, notes);
      }
      notes.push(`${harness} reads .agents/skills natively (${projectSkills.size} managed skill(s)).`);
      results.push({
        harness,
        status: "native",
        notes,
        linkChanges: [],
      });
      continue;
    }

    if (harness === "claude-code") {
      const notes: string[] = [];
      const activeClaudeSelectors = syncClaudePlugins(
        claudePlugins,
        globalPaths.claudeDir,
        "project",
        projectPaths.projectRoot,
        dryRun,
        offline,
        env,
        notes,
      );

      const pluginOwnedSkills = getClaudePluginDeliveredSkills(
        globalPaths.claudeDir,
        env,
        projectPaths.claudeDir,
      );
      for (const cp of claudePlugins) {
        const selector = `${cp.pluginName}@${cp.marketplaceName}`;
        if (!activeClaudeSelectors.has(selector)) continue;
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
  if (commandExists("copilot", env) || existsSync(paths.copilotDir)) {
    detected.push("github-copilot");
  }
  return detected.length > 0 ? detected : ["codex", "claude-code"];
}
