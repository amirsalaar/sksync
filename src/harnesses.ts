import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { reconcileHarnessSymlinks, type LinkChange } from "./linker";
import type { RuntimePaths } from "./paths";
import type { HarnessName, ResolvedClaudePlugin, SksyncState } from "./types";

export type HarnessSyncResult = {
  harness: HarnessName;
  status: "synced" | "native" | "skipped";
  notes: string[];
  linkChanges: LinkChange[];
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
 * Inspect enabled Claude Code plugins from live ~/.claude/settings.json and installed_plugins.json
 * (falling back to `claude plugin list --json`) to collect all skill names already provided by plugins.
 */
export function getClaudePluginDeliveredSkills(
  claudeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Set<string> {
  const delivered = new Set<string>();
  const pluginDirs = new Set<string>();

  // 1. Fast filesystem read of settings.json + installed_plugins.json (works offline and in isolated tests)
  const settingsPath = join(claudeDir, "settings.json");
  const installedPath = join(claudeDir, "plugins", "installed_plugins.json");
  if (existsSync(settingsPath) && existsSync(installedPath)) {
    try {
      const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
      const installed = JSON.parse(readFileSync(installedPath, "utf8")) as unknown;
      if (isRecord(settings) && isRecord(settings.enabledPlugins) && isRecord(installed) && isRecord(installed.plugins)) {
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
    } catch {
      // Fall through to CLI fallback if settings JSON is partial
    }
  }

  // 2. Also query `claude plugin list --json` if available so readFromFolder overrides are captured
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

/**
 * List all valid top-level skills currently in canonical ~/.agents/skills/ (managed + optional external).
 */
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
    if (dryRun) {
      notes.push(`[dry-run] claude plugin install ${selector}`);
    } else {
      try {
        execFileSync("claude", ["plugin", "install", selector], {
          env,
          stdio: "ignore",
          timeout: 30_000,
        });
        notes.push(`ensured Claude plugin: ${selector}`);
      } catch {
        notes.push(`warning: failed to install Claude plugin ${selector}`);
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
  // In dry-run, newly managed skills might not yet exist on disk; synthesize their canonical paths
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
      syncClaudePlugins(claudePlugins, dryRun, env, notes);

      // Deduplicate against BOTH already-enabled Claude plugins and any newly declared claudePlugins
      const pluginOwnedSkills = getClaudePluginDeliveredSkills(paths.claudeDir, env);
      for (const cp of claudePlugins) {
        for (const s of cp.skillNames) pluginOwnedSkills.add(s);
      }

      const desiredClaudeLinks = new Map<string, string>();
      let skippedPluginDups = 0;
      for (const [name, target] of canonicalSkills.entries()) {
        if (pluginOwnedSkills.has(name)) {
          skippedPluginDups++;
          // Also remove an existing ~/.claude/skills/<name> symlink pointing to ~/.agents/skills/<name> to eliminate duplicates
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
        notes: [`projected ${desiredClaudeCount(canonicalSkills)} skill symlink(s) to ${targetDir}.`],
        linkChanges: changes,
      });
    }
  }

  return results;
}

function desiredClaudeCount(map: Map<string, string>): number {
  return map.size;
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
  return detected.length > 0 ? detected : ["codex", "claude-code"];
}
