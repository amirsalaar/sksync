#!/usr/bin/env bun
import pkg from "../package.json";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as clack from "@clack/prompts";
import {
  loadConfig,
  loadLockfile,
  loadState,
  saveConfig,
  saveLockfile,
  saveState,
} from "./config";
import { isCompletionShell, renderCompletion } from "./completions";
import { discoverRepo } from "./discovery";
import {
  promptAddSelection,
  promptHarnesses,
  shouldPromptAdd,
  shouldPromptHarnesses,
} from "./prompts";
import { runDoctor, validateMarketplaceRepo } from "./doctor";
import {
  collectLockKeepPaths,
  isPathInsideRoot,
  materializeSource,
  pruneStoreCache,
} from "./git";
import {
  collectCanonicalSkillPaths,
  detectInstalledHarnesses,
  projectToHarnesses,
  projectToProjectHarnesses,
} from "./harnesses";
import { reconcileCanonicalLinks, updateManagedGitignore } from "./linker";
import {
  deriveAlias,
  findGitRoot,
  findProjectManifest,
  resolvePaths,
  resolveProjectPaths,
  type ProjectPaths,
  type RuntimePaths,
} from "./paths";
import { resolveSources, sourceAliasFor, type DiscoveredSourceEntry } from "./resolver";
import {
  checkForUpdateNotice,
  runSelfUpdate,
  shouldCheckForUpdates,
} from "./update";
import {
  ALL_HARNESSES,
  type HarnessName,
  type InstallScope,
  type SksyncConfig,
  type SourceSpec,
} from "./types";

const VERSION = pkg.version;

const HELP = `sksync v${VERSION} - Symlink-first Agent Skills and plugin sync across AI coding harnesses.

Usage:
  sksync <command> [options]

Commands:
  init                       Create global config.json or project .sksync.json
  add <repo> [options]       Add a remote repo (owner/repo, git URL) or local path and sync
  remove <alias|repo>        Remove a source from config and prune its managed symlinks
  sync [options]             Clone/resolve sources, symlink skills, and project to harnesses
  update [alias]             Pull latest commits for remote sources, update lockfile, and sync
  list [--json]              Show configured sources, resolved skills, and managed symlinks
  doctor [--strict] [--json] Audit duplicates, broken symlinks/hooks, stale caches, portability, budget
  validate [path] [--strict] Validate a marketplace or skills repo (no skill-only plugins, no commands/, etc.)
  prune [--dry-run] [--json] Remove orphaned repos/ and stale checkouts/ not used by global or known projects
  completion <zsh|bash|fish> Print shell tab-completion script
  self-update [--ref <ref>]  Update global sksync to the latest release (Bun, npm, pnpm)

Scope Options:
  -g, --global               Target global scope (~/.config/sksync, ~/.agents/skills)
  -p, --project              Target project scope (<repo>/.sksync.json, <repo>/.agents/skills)

Options:
  --dry-run                  Preview all changes without mutating disk or lockfile
  --tag <t1,t2>              Override active machine tags for sync/update
  --harnesses <h1,h2>        Harnesses for init (codex,claude-code,pi,hermes,cursor,opencode,antigravity,github-copilot)
  --alias <name>             Short alias for "add"
  --ref <branch|tag|sha>     Git ref for "add"
  --sparse <p1,p2>           Sparse-checkout paths for large monorepos on "add"
  --profile <p1,p2>          Select marketplace profile bundle(s) for "add"
  --plugin <name>            Include plugin name (repeatable) for "add"
  --skill <name>             Include skill name/glob (repeatable) for "add"
  --exclude <name>           Exclude skill name/glob (repeatable) for "add"
  --all                      Skip interactive picker on "add" and symlink all discovered skills
  --claude-plugins           Also install Claude-native plugins (hooks/agents/commands/MCP) for "add"
  --antigravity-plugins      Register non-skill Antigravity plugins in plugins.json (auto-excluded from skills.json)
  --codex-plugins            Install opted-in non-skill Codex plugins (skips skill-only packs)
  --when-tag <t1,t2>         Gate added source behind machine tag(s)
  --frozen-lockfile          Checkout exact commit SHAs from lockfile
  --offline                  Use cached local repo store without network calls
  --force                    Overwrite existing config.json / .sksync.json on "init"
  --no-sync                  With add/remove, update config only
  --json                     Machine-readable JSON output
  -h, --help                 Show help
  -v, --version              Show version
`;

type ParsedArgs = {
  command: string;
  positionals: string[];
  flags: Set<string>;
  values: Map<string, string[]>;
};

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Set<string>();
  const values = new Map<string, string[]>();

  const booleanFlags = new Set([
    "--help",
    "--version",
    "--global",
    "--project",
    "--dry-run",
    "--force",
    "--all",
    "--strict",
    "--offline",
    "--frozen-lockfile",
    "--no-sync",
    "--json",
    "--claude-plugins",
    "--antigravity-plugins",
    "--codex-plugins",
  ]);

  const valueFlags = new Set([
    "--tag",
    "--sparse",
    "--profile",
    "--harnesses",
    "--alias",
    "--ref",
    "--plugin",
    "--skill",
    "--exclude",
    "--when-tag",
  ]);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      flags.add("--help");
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      flags.add("--version");
      continue;
    }
    if (arg === "-g" || arg === "--global") {
      flags.add("--global");
      continue;
    }
    if (arg === "-p" || arg === "--project") {
      flags.add("--project");
      continue;
    }
    // Support --flag=value syntax cleanly
    const eqIdx = arg.startsWith("--") ? arg.indexOf("=") : -1;
    if (eqIdx > 0) {
      const flagName = arg.slice(0, eqIdx);
      const inlineValue = arg.slice(eqIdx + 1);
      if (valueFlags.has(flagName)) {
        if (!inlineValue) {
          throw new Error(`Missing value for ${flagName}. Run "sksync --help" for usage.`);
        }
        const list = values.get(flagName) ?? [];
        list.push(inlineValue);
        values.set(flagName, list);
        continue;
      }
      throw new Error(`Unknown option "${flagName}". Run "sksync --help" for usage.`);
    }
    if (valueFlags.has(arg)) {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error(`Missing value for ${arg}. Run "sksync --help" for usage.`);
      }
      const list = values.get(arg) ?? [];
      list.push(next);
      values.set(arg, list);
      i++;
      continue;
    }
    if (booleanFlags.has(arg)) {
      flags.add(arg);
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") {
      throw new Error(`Unknown option "${arg}". Run "sksync --help" for usage.`);
    }
    positionals.push(arg);
  }

  const [command = "help", ...rest] = positionals;
  return { command, positionals: rest, flags, values };
}

function csvValues(values: Map<string, string[]>, key: string): string[] {
  const raw = values.get(key) ?? [];
  return raw
    .flatMap((v) => v.split(","))
    .map((s) => s.trim())
    .filter(Boolean);
}

async function promptScope(projectRoot: string): Promise<InstallScope> {
  const answer = await clack.select({
    message: `Inside Git repo "${basename(projectRoot)}". Choose install scope:`,
    options: [
      { value: "project", label: "Project", hint: `${basename(projectRoot)}/.agents/skills (pinned per SHA)` },
      { value: "global", label: "Global", hint: "~/.agents/skills" },
    ],
  });
  if (clack.isCancel(answer)) {
    clack.cancel("Cancelled.");
    process.exit(0);
  }
  return answer as InstallScope;
}

async function resolveScope(options: {
  command: string;
  flags: ReadonlySet<string>;
  cwd: string;
  globalPaths: RuntimePaths;
  env: NodeJS.ProcessEnv;
  isInteractive?: boolean;
}): Promise<{ scope: InstallScope; projectPaths: ProjectPaths | null }> {
  const { command, flags, cwd, globalPaths, env } = options;
  const wantGlobal = flags.has("--global");
  const wantProject = flags.has("--project");

  if (wantGlobal && wantProject) {
    throw new Error("Cannot pass both --global (-g) and --project (-p).");
  }

  const gitRoot = findGitRoot(cwd, globalPaths.home, env);

  if (wantGlobal) {
    return { scope: "global", projectPaths: null };
  }

  if (wantProject) {
    const root = gitRoot ?? cwd;
    return { scope: "project", projectPaths: resolveProjectPaths(root) };
  }

  // Mutating commands: prompt on TTY inside a Git repo, fail clearly when non-interactive
  if (command === "init" || command === "add" || command === "remove" || command === "rm") {
    if (!gitRoot) {
      return { scope: "global", projectPaths: null };
    }
    const interactive = options.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (interactive) {
      const chosen = await promptScope(gitRoot);
      return chosen === "project"
        ? { scope: "project", projectPaths: resolveProjectPaths(gitRoot) }
        : { scope: "global", projectPaths: null };
    }
    throw new Error(
      `Inside Git repository "${basename(gitRoot)}" with no scope flag. Pass -p/--project or -g/--global.`,
    );
  }

  // Non-interactive-friendly commands (sync, update, list, doctor): auto-select project if .sksync.json exists
  const manifestRoot = findProjectManifest(cwd, globalPaths.home, env);
  if (manifestRoot) {
    return { scope: "project", projectPaths: resolveProjectPaths(manifestRoot) };
  }
  return { scope: "global", projectPaths: null };
}

export function runSync(
  paths: RuntimePaths,
  options: {
    scope: InstallScope;
    projectPaths: ProjectPaths | null;
    update: boolean;
    dryRun: boolean;
    offline: boolean;
    frozenLockfile: boolean;
    cliTags?: string[];
    onlyAlias?: string;
    cwd: string;
    json: boolean;
    env?: NodeJS.ProcessEnv;
    configOverride?: SksyncConfig;
  },
): number {
  const env = options.env ?? process.env;
  const isProject = options.scope === "project" && options.projectPaths !== null;
  const activeConfigPath = isProject ? options.projectPaths!.configPath : paths.configPath;
  const activeLockPath = isProject ? options.projectPaths!.lockPath : paths.lockPath;
  const activeStatePath = isProject ? options.projectPaths!.statePath : paths.statePath;
  const activeCanonicalDir = isProject
    ? options.projectPaths!.canonicalSkillsDir
    : paths.canonicalSkillsDir;

  const baseConfig =
    options.configOverride ??
    loadConfig(activeConfigPath, isProject ? detectInstalledHarnesses(paths, env) : undefined);

  const effectiveTags =
    options.cliTags && options.cliTags.length > 0
      ? [...new Set(options.cliTags)]
      : [...(baseConfig.tags ?? [])];
  const config: SksyncConfig = { ...baseConfig, tags: effectiveTags };

  const lock = loadLockfile(activeLockPath);
  const state = loadState(activeStatePath);

  const discoveredEntries: DiscoveredSourceEntry[] = [];
  const syncActions: Array<{ alias: string; repo: string; action: string; commit: string }> = [];

  const activeAliases = new Set(config.sources.map((spec) => sourceAliasFor(spec)));
  for (const existingAlias of Object.keys(lock.sources)) {
    if (!activeAliases.has(existingAlias)) {
      delete lock.sources[existingAlias];
    }
  }

  const activeBaseDir = isProject ? options.projectPaths!.projectRoot : dirname(paths.configPath);
  for (const spec of config.sources) {
    const alias = sourceAliasFor(spec);
    const shouldUpdate = options.update && (!options.onlyAlias || options.onlyAlias === alias);
    const materialized = materializeSource(spec, {
      reposDir: paths.reposDir,
      checkoutsDir: paths.checkoutsDir,
      homeDir: paths.home,
      baseDir: activeBaseDir,
      update: shouldUpdate,
      offline: options.offline,
      frozenLockfile: options.frozenLockfile,
      // Project scope always uses immutable per-SHA worktrees so projects never clobber each other or global
      pinCheckout: isProject || options.frozenLockfile,
      dryRun: options.dryRun,
      existingLock: lock.sources[alias],
    });
    lock.sources[alias] = materialized.lockEntry;
    syncActions.push({
      alias,
      repo: spec.repo,
      action: materialized.action,
      commit: materialized.lockEntry.commit.slice(0, 10),
    });

    if (existsSync(materialized.localPath)) {
      discoveredEntries.push({
        spec,
        alias,
        discovered: discoverRepo(materialized.localPath),
      });
    }
  }

  const resolved = resolveSources(config, discoveredEntries);
  const canonicalResult = reconcileCanonicalLinks({
    canonicalDir: activeCanonicalDir,
    backupsDir: paths.backupsDir,
    desired: resolved.skills,
    previousManaged: state.canonicalLinks,
    managedStoreRoot: paths.dataDir,
    dryRun: options.dryRun,
  });
  state.canonicalLinks = canonicalResult.nextManaged;

  const warnings = [...resolved.warnings];
  if (isProject) {
    for (const spec of config.sources) {
      const trimmed = spec.repo.trim();
      if (
        trimmed.startsWith("/") ||
        trimmed.startsWith("~/") ||
        trimmed.startsWith("./") ||
        trimmed.startsWith("../") ||
        trimmed === "." ||
        trimmed === ".." ||
        trimmed.startsWith("file://")
      ) {
        warnings.push(
          `Source "${sourceAliasFor(spec)}" uses a local or file:// path ("${spec.repo}"); .sksync.lock.json will not work on other machines.`,
        );
      }
    }
  }
  let harnessResults;
  let gitignoreUpdated = false;

  if (isProject) {
    // Warn immediately if any project skill shadows or duplicates a global skill
    const globalSkills = collectCanonicalSkillPaths(paths.canonicalSkillsDir, new Set(), true);
    for (const skill of resolved.skills) {
      if (globalSkills.has(skill.name)) {
        warnings.push(
          `Skill "${skill.name}" is already active globally in ${paths.canonicalSkillsDir} (may duplicate or shadow across harnesses).`,
        );
      }
    }

    const projected = projectToProjectHarnesses({
      harnesses: config.harnesses,
      globalPaths: paths,
      projectPaths: options.projectPaths!,
      managedSkillNames: new Set(resolved.skills.map((s) => s.name)),
      claudePlugins: resolved.claudePlugins,
      antigravityPlugins: resolved.antigravityPlugins,
      codexPlugins: resolved.codexPlugins,
      state,
      dryRun: options.dryRun,
      offline: options.offline,
      env,
    });
    harnessResults = projected.results;
    gitignoreUpdated = updateManagedGitignore(
      options.projectPaths!.gitignorePath,
      projected.managedRelPaths,
      options.dryRun,
    );
  } else {
    harnessResults = projectToHarnesses({
      harnesses: config.harnesses,
      paths,
      managedSkillNames: new Set(resolved.skills.map((s) => s.name)),
      includeExternalSkills: config.projectExternalSkills ?? true,
      claudePlugins: resolved.claudePlugins,
      antigravityPlugins: resolved.antigravityPlugins,
      codexPlugins: resolved.codexPlugins,
      state,
      dryRun: options.dryRun,
      offline: options.offline,
      env,
    });
  }

  if (!options.dryRun) {
    saveLockfile(activeLockPath, lock);
    saveState(activeStatePath, state);
    if (isProject && options.projectPaths) {
      const globalState = loadState(paths.statePath);
      const known = new Set(globalState.knownProjects ?? []);
      if (!known.has(options.projectPaths.projectRoot)) {
        known.add(options.projectPaths.projectRoot);
        globalState.knownProjects = [...known].sort();
        saveState(paths.statePath, globalState);
      }
    }
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          scope: options.scope,
          projectRoot: isProject ? options.projectPaths!.projectRoot : null,
          dryRun: options.dryRun,
          sources: syncActions,
          resolvedSkillCount: resolved.skills.length,
          conflicts: resolved.conflicts,
          warnings,
          canonicalChanges: canonicalResult.changes,
          gitignoreUpdated,
          harnesses: harnessResults,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (options.dryRun) console.log("[dry-run] No files or symlinks modified.");
  console.log(
    `Scope: ${options.scope}${isProject ? ` (${options.projectPaths!.projectRoot})` : ""}`,
  );

  console.log(`\nSources (${syncActions.length}):`);
  for (const s of syncActions) {
    console.log(`  - ${s.alias} (${s.repo}) [${s.action} @ ${s.commit}]`);
  }

  const linked = canonicalResult.changes.filter((c) => c.action === "linked").length;
  const updated = canonicalResult.changes.filter((c) => c.action === "updated").length;
  const pruned = canonicalResult.changes.filter((c) => c.action === "pruned").length;
  const unchanged = canonicalResult.changes.filter((c) => c.action === "unchanged").length;
  const backedUp = canonicalResult.changes.filter((c) => c.action === "backed-up").length;
  console.log(
    `\nCanonical root (${activeCanonicalDir}): ${resolved.skills.length} managed skill(s) [linked=${linked}, updated=${updated}, pruned=${pruned}, unchanged=${unchanged}${backedUp ? `, backed-up=${backedUp}` : ""}]`,
  );
  if (isProject && gitignoreUpdated) {
    console.log(`Updated managed block in ${options.projectPaths!.gitignorePath}`);
  }

  if (resolved.conflicts.length > 0) {
    console.log(`\nSkill conflicts resolved (earlier source wins):`);
    for (const c of resolved.conflicts) {
      console.log(`  - ${c.skillName}: kept "${c.winnerSource}", skipped "${c.skippedSource}"`);
    }
  }

  if (warnings.length > 0) {
    console.log(`\nWarnings:`);
    for (const w of warnings) {
      console.log(`  ! ${w}`);
    }
  }

  console.log(`\nHarnesses:`);
  for (const h of harnessResults) {
    const lc = h.linkChanges;
    const summary =
      lc.length > 0
        ? ` [linked=${lc.filter((c) => c.action === "linked").length}, updated=${lc.filter((c) => c.action === "updated").length}, pruned=${lc.filter((c) => c.action === "pruned").length}, unchanged=${lc.filter((c) => c.action === "unchanged").length}]`
        : "";
    console.log(`  - ${h.harness} (${h.status})${summary}`);
    for (const note of h.notes) {
      console.log(`      ${note}`);
    }
  }

  return 0;
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.flags.has("--version")) {
    console.log(VERSION);
    return 0;
  }
  if (parsed.command === "help" || parsed.flags.has("--help")) {
    console.log(HELP);
    return 0;
  }

  if (parsed.command === "self-update") {
    return await runSelfUpdate({
      currentVersion: VERSION,
      explicitRef: parsed.values.get("--ref")?.[0],
      env,
    });
  }

  const paths = resolvePaths(env);
  const dryRun = parsed.flags.has("--dry-run");
  const jsonOut = parsed.flags.has("--json");

  const { scope, projectPaths } = await resolveScope({
    command: parsed.command,
    flags: parsed.flags,
    cwd,
    globalPaths: paths,
    env,
  });
  const isProject = scope === "project" && projectPaths !== null;
  const activeConfigPath = isProject ? projectPaths!.configPath : paths.configPath;
  const activeLockPath = isProject ? projectPaths!.lockPath : paths.lockPath;
  const activeStatePath = isProject ? projectPaths!.statePath : paths.statePath;

  if (parsed.command === "init") {
    if (existsSync(activeConfigPath) && !parsed.flags.has("--force")) {
      console.log(`Config already exists at ${activeConfigPath} (use --force to overwrite).`);
      return 0;
    }
    const requestedHarnesses = csvValues(parsed.values, "--harnesses");
    let harnesses: HarnessName[];
    if (requestedHarnesses.length > 0) {
      harnesses = requestedHarnesses.map((h) => {
        if (!(ALL_HARNESSES as readonly string[]).includes(h)) {
          throw new Error(`Unknown harness "${h}". Supported: ${ALL_HARNESSES.join(", ")}`);
        }
        return h as HarnessName;
      });
    } else {
      const detected = detectInstalledHarnesses(paths, env);
      if (
        shouldPromptHarnesses({
          explicitHarnesses: requestedHarnesses,
          flags: parsed.flags,
          jsonOut,
          dryRun,
        })
      ) {
        const picked = await promptHarnesses({
          detected,
          allHarnesses: ALL_HARNESSES,
          scope,
        });
        if (!picked) return 0;
        harnesses = picked;
      } else {
        harnesses = detected;
      }
    }

    const config: SksyncConfig = {
      version: 1,
      harnesses,
      tags: [],
      sources: [],
      exclude: [],
      ...(isProject ? {} : { projectExternalSkills: true }),
    };
    if (!dryRun) saveConfig(activeConfigPath, config);
    if (jsonOut) {
      console.log(JSON.stringify({ scope, configPath: activeConfigPath, config }, null, 2));
    } else {
      console.log(`${dryRun ? "[dry-run] Would create" : "Created"} ${activeConfigPath} (${scope})`);
      console.log(`Harnesses: ${harnesses.join(", ")}`);
    }
    return 0;
  }

  if (parsed.command === "add") {
    const repo = parsed.positionals[0];
    if (!repo) {
      throw new Error("Usage: sksync add [-p|-g] <owner/repo|git-url|local-path> [options]");
    }
    const configExisted = existsSync(activeConfigPath);
    let promptedHarnessesBanner = false;
    let initialHarnesses = detectInstalledHarnesses(paths, env);
    if (
      !configExisted &&
      shouldPromptHarnesses({
        explicitHarnesses: [],
        flags: parsed.flags,
        jsonOut,
        dryRun,
      })
    ) {
      const picked = await promptHarnesses({
        detected: initialHarnesses,
        allHarnesses: ALL_HARNESSES,
        scope,
      });
      if (!picked) return 0;
      initialHarnesses = picked;
      promptedHarnessesBanner = true;
    }

    const config: SksyncConfig = configExisted
      ? loadConfig(activeConfigPath, isProject ? initialHarnesses : undefined)
      : {
          version: 1,
          harnesses: initialHarnesses,
          tags: [],
          sources: [],
          exclude: [],
          ...(isProject ? {} : { projectExternalSkills: true }),
        };

    const alias = parsed.values.get("--alias")?.[0] ?? deriveAlias(repo);
    const sparsePaths = csvValues(parsed.values, "--sparse");
    const profiles = csvValues(parsed.values, "--profile");
    const plugins = csvValues(parsed.values, "--plugin");
    const skills = csvValues(parsed.values, "--skill");
    const exclude = csvValues(parsed.values, "--exclude");
    const whenTags = csvValues(parsed.values, "--when-tag");
    const ref = parsed.values.get("--ref")?.[0];

    const spec: SourceSpec = { alias, repo };
    if (ref) spec.ref = ref;
    if (sparsePaths.length > 0) spec.sparsePaths = sparsePaths;
    if (profiles.length > 0) spec.profiles = profiles;
    if (plugins.length > 0) spec.plugins = plugins;
    if (skills.length > 0) spec.skills = skills;
    if (exclude.length > 0) spec.exclude = exclude;
    if (whenTags.length > 0) spec.whenTags = whenTags;
    if (parsed.flags.has("--claude-plugins")) spec.claudePlugins = true;
    if (parsed.flags.has("--antigravity-plugins") || parsed.flags.has("--codex-plugins")) {
      spec.nativePlugins = {
        ...(spec.nativePlugins ?? {}),
        ...(parsed.flags.has("--antigravity-plugins") ? { antigravity: true } : {}),
        ...(parsed.flags.has("--codex-plugins") ? { codex: true } : {}),
      };
    }

    let finalSpec: SourceSpec = spec;
    if (
      shouldPromptAdd({
        spec,
        flags: parsed.flags,
        jsonOut,
        dryRun,
      })
    ) {
      const spinner = clack.spinner();
      spinner.start(`Inspecting ${repo}...`);
      const existingLock = loadLockfile(activeLockPath).sources[alias];
      let materializedPath: string | null = null;
      try {
        const mat = materializeSource(spec, {
          reposDir: paths.reposDir,
          checkoutsDir: paths.checkoutsDir,
          homeDir: paths.home,
          update: false,
          offline: parsed.flags.has("--offline"),
          frozenLockfile: parsed.flags.has("--frozen-lockfile"),
          pinCheckout: isProject || parsed.flags.has("--frozen-lockfile"),
          dryRun: false,
          existingLock,
        });
        materializedPath = mat.localPath;
        spinner.stop(`Inspected ${repo}`);
      } catch (err) {
        spinner.stop(`Failed to inspect ${repo}`);
        throw err;
      }

      if (materializedPath && existsSync(materializedPath)) {
        const discovered = discoverRepo(materializedPath);
        const chosen = await promptAddSelection({
          discovered,
          harnesses: config.harnesses,
          spec,
          showBanner: !promptedHarnessesBanner,
        });
        if (!chosen) return 0;
        finalSpec = chosen;
      }
    }

    const existingIdx = config.sources.findIndex(
      (s) => sourceAliasFor(s) === alias || s.repo === repo,
    );
    if (existingIdx >= 0) {
      config.sources[existingIdx] = finalSpec;
    } else {
      config.sources.push(finalSpec);
    }

    if (!dryRun) saveConfig(activeConfigPath, config);
    if (parsed.flags.has("--no-sync")) {
      console.log(
        `${dryRun ? "[dry-run] Would save" : "Saved"} source "${alias}" (${repo}) to ${activeConfigPath} (${scope})`,
      );
      return 0;
    }
    const code = await runSync(paths, {
      scope,
      projectPaths,
      update: false,
      dryRun,
      offline: parsed.flags.has("--offline"),
      frozenLockfile: parsed.flags.has("--frozen-lockfile"),
      cwd,
      json: jsonOut,
      env,
      configOverride: config,
    });
    if (
      code === 0 &&
      !jsonOut &&
      !dryRun &&
      Boolean(process.stdout.isTTY) &&
      !skills.includes("skill-audit")
    ) {
      console.log(
        `\nTip: audit newly added skills for currency, fluff, and prompt-budget ROI with the optional "skill-audit" skill (or run "sksync doctor").`,
      );
    }
    return code;
  }

  if (parsed.command === "remove" || parsed.command === "rm") {
    const selector = parsed.positionals[0];
    if (!selector) {
      throw new Error("Usage: sksync remove [-p|-g] <alias|repo>");
    }
    const config = loadConfig(
      activeConfigPath,
      isProject ? detectInstalledHarnesses(paths, env) : undefined,
    );
    const before = config.sources.length;
    config.sources = config.sources.filter(
      (s) => sourceAliasFor(s) !== selector && s.repo !== selector,
    );
    if (config.sources.length === before) {
      throw new Error(`Source "${selector}" not found in ${activeConfigPath}`);
    }
    if (!dryRun) saveConfig(activeConfigPath, config);
    if (parsed.flags.has("--no-sync")) {
      console.log(
        `${dryRun ? "[dry-run] Would remove" : "Removed"} "${selector}" from ${activeConfigPath} (${scope})`,
      );
      return 0;
    }
    return runSync(paths, {
      scope,
      projectPaths,
      update: false,
      dryRun,
      offline: true,
      frozenLockfile: false,
      cwd,
      json: jsonOut,
      env,
      configOverride: config,
    });
  }

  if (parsed.command === "sync" || parsed.command === "update") {
    const cliTags = csvValues(parsed.values, "--tag");
    return runSync(paths, {
      scope,
      projectPaths,
      update: parsed.command === "update",
      dryRun,
      offline: parsed.flags.has("--offline"),
      frozenLockfile: parsed.flags.has("--frozen-lockfile"),
      cliTags: cliTags.length > 0 ? cliTags : undefined,
      onlyAlias: parsed.command === "update" ? parsed.positionals[0] : undefined,
      cwd,
      json: jsonOut,
      env,
    });
  }

  if (parsed.command === "list" || parsed.command === "ls") {
    const config = loadConfig(
      activeConfigPath,
      isProject ? detectInstalledHarnesses(paths, env) : undefined,
    );
    const lock = loadLockfile(activeLockPath);
    const state = loadState(activeStatePath);
    const summary = {
      scope,
      configPath: activeConfigPath,
      harnesses: config.harnesses,
      tags: config.tags ?? [],
      sources: config.sources.map((s) => {
        const alias = sourceAliasFor(s);
        return {
          alias,
          repo: s.repo,
          ref: s.ref ?? null,
          commit: lock.sources[alias]?.commit ?? null,
          profiles: s.profiles ?? [],
          whenTags: s.whenTags ?? [],
          plugins: s.plugins ?? [],
        };
      }),
      managedSkills: Object.entries(state.canonicalLinks)
        .map(([name, rec]) => ({ name, source: rec.sourceAlias, target: rec.target }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
    if (jsonOut) {
      console.log(JSON.stringify(summary, null, 2));
      return 0;
    }
    console.log(`Scope: ${summary.scope}`);
    console.log(`Config: ${summary.configPath}`);
    console.log(`Harnesses: ${summary.harnesses.join(", ")}`);
    console.log(`Active tags: ${summary.tags.join(", ") || "(none)"}`);
    console.log(`\nSources (${summary.sources.length}):`);
    for (const s of summary.sources) {
      console.log(
        `  - ${s.alias}: ${s.repo}${s.commit ? ` @ ${s.commit.slice(0, 10)}` : ""}`,
      );
    }
    console.log(`\nManaged canonical skills (${summary.managedSkills.length}):`);
    for (const sk of summary.managedSkills) {
      console.log(`  - ${sk.name}  [${sk.source}]`);
    }
    return 0;
  }

  if (parsed.command === "doctor") {
    const manifestRoot = parsed.flags.has("--global")
      ? null
      : findProjectManifest(cwd, paths.home, env);
    const report = runDoctor(paths, env, manifestRoot);
    if (jsonOut) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `sksync doctor: ${report.canonicalSkillCount} canonical skill(s), ~${report.estimatedPromptTokens} estimated prompt tokens`,
      );
      if (report.issues.length === 0) {
        console.log("All checks passed. Zero duplicates, zero broken symlinks, zero broken hooks.");
      } else {
        const errors = report.issues.filter((i) => i.severity === "error");
        const warns = report.issues.filter((i) => i.severity === "warn");
        const infos = report.issues.filter((i) => i.severity === "info");
        console.log(`Found ${errors.length} error(s), ${warns.length} warning(s), ${infos.length} info(s):\n`);
        for (const issue of report.issues) {
          console.log(`[${issue.severity.toUpperCase()}] (${issue.harness}/${issue.code}) ${issue.message}`);
          if (issue.fix) console.log(`    fix: ${issue.fix}`);
        }
      }
    }
    const strict = parsed.flags.has("--strict");
    const hasFailure = strict
      ? report.issues.some((i) => i.severity === "error" || i.severity === "warn")
      : report.issues.some((i) => i.severity === "error");
    return hasFailure ? 1 : 0;
  }

  if (parsed.command === "prune" || parsed.command === "gc") {
    const keepLocalPaths = new Set<string>();
    const keepPrefixes = new Set<string>();
    const globalState = loadState(paths.statePath);

    const protectLock = (
      lock: ReturnType<typeof loadLockfile>,
      baseDir: string,
      sparseByAlias?: ReadonlyMap<string, readonly string[]>,
    ): void => {
      for (const [alias, rec] of Object.entries(lock.sources)) {
        if (!rec) continue;
        const collected = collectLockKeepPaths(rec, paths, {
          baseDir,
          fallbackSparsePaths: sparseByAlias?.get(alias),
        });
        for (const p of collected.keepPaths) keepLocalPaths.add(p);
        for (const pref of collected.keepPrefixes) keepPrefixes.add(pref);
      }
    };

    const protectStateLinks = (st: ReturnType<typeof loadState>): void => {
      for (const rec of Object.values(st.canonicalLinks)) {
        if (rec?.target && isPathInsideRoot(rec.target, paths.dataDir)) {
          keepLocalPaths.add(resolve(rec.target));
        }
      }
    };

    // Protect live symlink targets in global state and derived store paths from global lockfile
    protectStateLinks(globalState);
    const globalSparse = new Map<string, readonly string[]>();
    if (existsSync(paths.configPath)) {
      try {
        for (const spec of loadConfig(paths.configPath).sources) {
          if (spec.sparsePaths?.length) globalSparse.set(sourceAliasFor(spec), spec.sparsePaths);
        }
      } catch {
        // Ignore unreadable config during prune
      }
    }
    protectLock(loadLockfile(paths.lockPath), dirname(paths.lockPath), globalSparse);

    const keptProjects: string[] = [];
    const droppedProjects: string[] = [];
    for (const projRoot of globalState.knownProjects ?? []) {
      const projLockPath = resolve(projRoot, ".sksync.lock.json");
      if (existsSync(projLockPath)) {
        keptProjects.push(projRoot);
        const projSparse = new Map<string, readonly string[]>();
        const projConfigPath = resolve(projRoot, ".sksync.json");
        if (existsSync(projConfigPath)) {
          try {
            for (const spec of loadConfig(projConfigPath).sources) {
              if (spec.sparsePaths?.length) projSparse.set(sourceAliasFor(spec), spec.sparsePaths);
            }
          } catch {
            // Ignore unreadable project config during prune
          }
        }
        const projStatePath = resolve(projRoot, ".sksync.state.json");
        if (existsSync(projStatePath)) {
          try {
            protectStateLinks(loadState(projStatePath));
          } catch {
            // Ignore unreadable project state during prune
          }
        }
        try {
          protectLock(loadLockfile(projLockPath), projRoot, projSparse);
        } catch {
          // Keep project registered even if lockfile temporarily invalid
        }
      } else {
        droppedProjects.push(projRoot);
      }
    }

    const result = pruneStoreCache({
      reposDir: paths.reposDir,
      checkoutsDir: paths.checkoutsDir,
      keepLocalPaths,
      keepPrefixes,
      dryRun,
    });
    if (!dryRun && droppedProjects.length > 0) {
      globalState.knownProjects = keptProjects.sort();
      saveState(paths.statePath, globalState);
    }

    const reclaimedMB = (result.reclaimedBytes / (1024 * 1024)).toFixed(1);
    if (jsonOut) {
      console.log(
        JSON.stringify(
          {
            dryRun,
            removedCheckouts: result.removedCheckouts,
            removedRepos: result.removedRepos,
            reclaimedBytes: result.reclaimedBytes,
            keptProjects,
            droppedProjects,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `${dryRun ? "[dry-run] Would remove" : "Removed"} ${result.removedCheckouts.length} stale checkout(s) and ${result.removedRepos.length} orphaned repo(s) (${reclaimedMB} MB).`,
      );
      if (keptProjects.length === 0) {
        console.log(
          "Note: no project roots are registered yet. Run \"sksync sync -p\" inside active repos before pruning if you want to keep their cached checkouts.",
        );
      }
      for (const p of result.removedCheckouts) console.log(`  - checkout: ${p}`);
      for (const r of result.removedRepos) console.log(`  - repo: ${r}`);
    }
    return 0;
  }

  if (parsed.command === "completion") {
    const shell = parsed.positionals[0] ?? "";
    if (!isCompletionShell(shell)) {
      throw new Error(`Usage: sksync completion <zsh|bash|fish>`);
    }
    process.stdout.write(renderCompletion(shell));
    return 0;
  }

  if (parsed.command === "__complete") {
    const topic = parsed.positionals[0] ?? "";
    if (topic === "aliases") {
      try {
        const projRoot = findProjectManifest(cwd, paths.home, env);
        const useProject =
          parsed.flags.has("--project") ||
          (!parsed.flags.has("--global") && Boolean(projRoot));
        const configFile = useProject && projRoot
          ? resolveProjectPaths(projRoot).configPath
          : paths.configPath;
        if (configFile && existsSync(configFile)) {
          const cfg = loadConfig(configFile);
          for (const spec of cfg.sources) {
            console.log(sourceAliasFor(spec));
          }
        }
      } catch {
        // Silent in completion helper
      }
    }
    return 0;
  }

  if (parsed.command === "validate") {
    const target = parsed.positionals[0] ? resolve(cwd, parsed.positionals[0]) : cwd;
    const strict = parsed.flags.has("--strict");
    const issues = validateMarketplaceRepo(target);
    const errors = issues.filter((i) => i.severity === "error");
    const warns = issues.filter((i) => i.severity === "warn");
    const infos = issues.filter((i) => i.severity === "info");
    const passed = strict
      ? errors.length === 0 && warns.length === 0
      : errors.length === 0;

    if (jsonOut) {
      console.log(JSON.stringify({ path: target, passed, strict, issues }, null, 2));
    } else {
      console.log(`sksync validate: ${target}`);
      if (issues.length === 0) {
        console.log("Passed. Zero portability or hygiene issues found.");
      } else {
        console.log(`Found ${errors.length} error(s), ${warns.length} warning(s), ${infos.length} info(s):\n`);
        for (const issue of issues) {
          console.log(`[${issue.severity.toUpperCase()}] (${issue.code}) ${issue.message}`);
          if (issue.fix) console.log(`    fix: ${issue.fix}`);
        }
      }
    }
    return passed ? 0 : 1;
  }

  throw new Error(`Unknown command "${parsed.command}". Run "sksync --help".`);
}

function isMainModule(): boolean {
  const selfPath = fileURLToPath(import.meta.url);
  if (selfPath.startsWith("/$bunfs/")) return true;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(selfPath);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const argv = process.argv.slice(2);
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    console.error(`sksync error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const checkPromise = shouldCheckForUpdates({
    command: parsed.command,
    flags: parsed.flags,
    env: process.env,
  })
    ? checkForUpdateNotice({ currentVersion: VERSION, env: process.env })
    : Promise.resolve(null);

  main(argv)
    .then(async (code) => {
      const notice = await Promise.race([
        checkPromise,
        new Promise<null>((r) => setTimeout(() => r(null), 200)),
      ]);
      if (notice) console.error(notice);
      process.exit(code);
    })
    .catch((error) => {
      console.error(`sksync error: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}
