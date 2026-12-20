#!/usr/bin/env bun
import { existsSync } from "node:fs";
import {
  findProjectConfig,
  loadConfig,
  loadLockfile,
  loadState,
  mergeLayeredConfig,
  saveConfig,
  saveLockfile,
  saveState,
} from "./config";
import { discoverRepo } from "./discovery";
import { runDoctor } from "./doctor";
import { materializeSource } from "./git";
import { detectInstalledHarnesses, projectToHarnesses } from "./harnesses";
import { reconcileCanonicalLinks } from "./linker";
import { deriveAlias, resolvePaths, type RuntimePaths } from "./paths";
import { resolveSources, sourceAliasFor, type DiscoveredSourceEntry } from "./resolver";
import {
  ALL_HARNESSES,
  type HarnessName,
  type SksyncConfig,
  type SourceSpec,
} from "./types";

const VERSION = "0.1.0";

const HELP = `sksync v${VERSION} - Symlink-first Agent Skills and plugin sync across AI coding harnesses.

Usage:
  sksync <command> [options]

Commands:
  init                       Create ~/.config/sksync/config.json with detected harnesses
  add <repo> [options]       Add a remote repo (owner/repo, git URL) or local path and sync
  remove <alias|repo>        Remove a source from config and prune its managed symlinks
  sync [options]             Clone/resolve sources, link into ~/.agents/skills, project to harnesses
  update [alias]             Pull latest commits for remote sources, update lockfile, and sync
  list [--json]              Show configured sources, resolved skills, and managed symlinks
  doctor [--json]            Audit duplicates, broken symlinks, broken hooks, stale caches, budget

Options:
  --dry-run                  Preview all changes without mutating disk or lockfile
  --tag <t1,t2>              Override active machine tags for sync/update
  --harnesses <h1,h2>        Harnesses for init (codex,claude-code,pi,hermes,cursor,opencode)
  --alias <name>             Short alias for "add"
  --ref <branch|tag|sha>     Git ref for "add"
  --sparse <p1,p2>           Sparse-checkout paths for large monorepos on "add"
  --profile <p1,p2>          Select marketplace profile bundle(s) for "add"
  --plugin <name>            Include plugin name (repeatable) for "add"
  --skill <name>             Include skill name/glob (repeatable) for "add"
  --exclude <name>           Exclude skill name/glob (repeatable) for "add"
  --claude-plugins           Also install Claude-native plugins (hooks/agents/commands/MCP) for "add"
  --when-tag <t1,t2>         Gate added source behind machine tag(s)
  --frozen-lockfile          Checkout exact commit SHAs from sksync.lock.json
  --offline                  Use cached local repo store without network calls
  --no-sync                  With add/remove, update config.json only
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
    if (valueFlags.has(arg)) {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error(`Missing value for ${arg}`);
      }
      const list = values.get(arg) ?? [];
      list.push(next);
      values.set(arg, list);
      i++;
      continue;
    }
    if (arg.startsWith("--")) {
      flags.add(arg);
      continue;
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

export function runSync(
  paths: RuntimePaths,
  options: {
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
  const baseConfig = options.configOverride ?? loadConfig(paths.configPath);
  const projectConfigPath = findProjectConfig(options.cwd);
  const config = mergeLayeredConfig(baseConfig, projectConfigPath, options.cliTags);
  const lock = loadLockfile(paths.lockPath);
  const state = loadState(paths.statePath);

  const discoveredEntries: DiscoveredSourceEntry[] = [];
  const syncActions: Array<{ alias: string; repo: string; action: string; commit: string }> = [];

  for (const spec of config.sources) {
    const alias = sourceAliasFor(spec);
    const shouldUpdate = options.update && (!options.onlyAlias || options.onlyAlias === alias);
    const materialized = materializeSource(spec, {
      reposDir: paths.reposDir,
      homeDir: paths.home,
      update: shouldUpdate,
      offline: options.offline,
      frozenLockfile: options.frozenLockfile,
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
    canonicalDir: paths.canonicalSkillsDir,
    backupsDir: paths.backupsDir,
    desired: resolved.skills,
    previousManaged: state.canonicalLinks,
    dryRun: options.dryRun,
  });
  state.canonicalLinks = canonicalResult.nextManaged;

  const harnessResults = projectToHarnesses({
    harnesses: config.harnesses,
    paths,
    managedSkillNames: new Set(resolved.skills.map((s) => s.name)),
    includeExternalSkills: config.projectExternalSkills ?? true,
    claudePlugins: resolved.claudePlugins,
    state,
    dryRun: options.dryRun,
    env: options.env,
  });

  if (!options.dryRun) {
    saveLockfile(paths.lockPath, lock);
    saveState(paths.statePath, state);
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          dryRun: options.dryRun,
          projectOverlay: projectConfigPath,
          sources: syncActions,
          resolvedSkillCount: resolved.skills.length,
          conflicts: resolved.conflicts,
          warnings: resolved.warnings,
          canonicalChanges: canonicalResult.changes,
          harnesses: harnessResults,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (options.dryRun) console.log("[dry-run] No files or symlinks modified.");
  if (projectConfigPath) console.log(`Project overlay: ${projectConfigPath}`);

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
    `\nCanonical root (${paths.canonicalSkillsDir}): ${resolved.skills.length} managed skill(s) [linked=${linked}, updated=${updated}, pruned=${pruned}, unchanged=${unchanged}${backedUp ? `, backed-up=${backedUp}` : ""}]`,
  );

  if (resolved.conflicts.length > 0) {
    console.log(`\nSkill conflicts resolved (earlier source wins):`);
    for (const c of resolved.conflicts) {
      console.log(`  - ${c.skillName}: kept "${c.winnerSource}", skipped "${c.skippedSource}"`);
    }
  }

  if (resolved.warnings.length > 0) {
    console.log(`\nWarnings:`);
    for (const w of resolved.warnings) {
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

export function main(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): number {
  const parsed = parseArgs(argv);
  if (parsed.flags.has("--version")) {
    console.log(VERSION);
    return 0;
  }
  if (parsed.flags.has("--help") || parsed.command === "help") {
    console.log(HELP);
    return 0;
  }

  const paths = resolvePaths(env);
  const dryRun = parsed.flags.has("--dry-run");
  const jsonOut = parsed.flags.has("--json");

  if (parsed.command === "init") {
    if (existsSync(paths.configPath) && !parsed.flags.has("--force")) {
      console.log(`Config already exists at ${paths.configPath} (use --force to overwrite).`);
      return 0;
    }
    const requestedHarnesses = csvValues(parsed.values, "--harnesses");
    const harnesses: HarnessName[] =
      requestedHarnesses.length > 0
        ? requestedHarnesses.map((h) => {
            if (!(ALL_HARNESSES as readonly string[]).includes(h)) {
              throw new Error(`Unknown harness "${h}". Supported: ${ALL_HARNESSES.join(", ")}`);
            }
            return h as HarnessName;
          })
        : detectInstalledHarnesses(paths, env);

    const config: SksyncConfig = {
      version: 1,
      harnesses,
      tags: [],
      sources: [],
      exclude: [],
      projectExternalSkills: true,
    };
    if (!dryRun) saveConfig(paths.configPath, config);
    if (jsonOut) {
      console.log(JSON.stringify({ configPath: paths.configPath, config }, null, 2));
    } else {
      console.log(`${dryRun ? "[dry-run] Would create" : "Created"} ${paths.configPath}`);
      console.log(`Harnesses: ${harnesses.join(", ")}`);
    }
    return 0;
  }

  if (parsed.command === "add") {
    const repo = parsed.positionals[0];
    if (!repo) {
      throw new Error('Usage: sksync add <owner/repo|git-url|local-path> [options]');
    }
    const config: SksyncConfig = existsSync(paths.configPath)
      ? loadConfig(paths.configPath)
      : {
          version: 1,
          harnesses: detectInstalledHarnesses(paths, env),
          tags: [],
          sources: [],
          exclude: [],
          projectExternalSkills: true,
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

    const existingIdx = config.sources.findIndex(
      (s) => sourceAliasFor(s) === alias || s.repo === repo,
    );
    if (existingIdx >= 0) {
      config.sources[existingIdx] = spec;
    } else {
      config.sources.push(spec);
    }

    if (!dryRun) saveConfig(paths.configPath, config);
    if (parsed.flags.has("--no-sync")) {
      console.log(`Saved source "${alias}" (${repo}) to ${paths.configPath}`);
      return 0;
    }
    return runSync(paths, {
      update: false,
      dryRun,
      offline: parsed.flags.has("--offline"),
      frozenLockfile: parsed.flags.has("--frozen-lockfile"),
      cwd,
      json: jsonOut,
      env,
      configOverride: config,
    });
  }

  if (parsed.command === "remove" || parsed.command === "rm") {
    const selector = parsed.positionals[0];
    if (!selector) {
      throw new Error("Usage: sksync remove <alias|repo>");
    }
    const config = loadConfig(paths.configPath);
    const before = config.sources.length;
    config.sources = config.sources.filter(
      (s) => sourceAliasFor(s) !== selector && s.repo !== selector,
    );
    if (config.sources.length === before) {
      throw new Error(`Source "${selector}" not found in ${paths.configPath}`);
    }
    if (!dryRun) saveConfig(paths.configPath, config);
    if (parsed.flags.has("--no-sync")) {
      console.log(`Removed "${selector}" from ${paths.configPath}`);
      return 0;
    }
    return runSync(paths, {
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
    const config = loadConfig(paths.configPath);
    const lock = loadLockfile(paths.lockPath);
    const state = loadState(paths.statePath);
    const summary = {
      configPath: paths.configPath,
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
    const report = runDoctor(paths, env);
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
    return report.issues.some((i) => i.severity === "error") ? 1 : 0;
  }

  throw new Error(`Unknown command "${parsed.command}". Run "sksync --help".`);
}

if (import.meta.main) {
  try {
    const code = main();
    process.exit(code);
  } catch (error) {
    console.error(`sksync error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
