import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  ALL_HARNESSES,
  type HarnessName,
  type SksyncConfig,
  type SksyncLockfile,
  type SksyncState,
  type SourceSpec,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function assertHarnessName(value: string): HarnessName {
  if ((ALL_HARNESSES as readonly string[]).includes(value)) {
    return value as HarnessName;
  }
  throw new Error(
    `Unknown harness "${value}". Supported harnesses: ${ALL_HARNESSES.join(", ")}`,
  );
}

function validateSourceSpec(raw: unknown, index: number): SourceSpec {
  if (!isRecord(raw)) {
    throw new Error(`sources[${index}] must be an object`);
  }
  if (typeof raw.repo !== "string" || raw.repo.trim().length === 0) {
    throw new Error(`sources[${index}].repo must be a non-empty string`);
  }
  const spec: SourceSpec = { repo: raw.repo.trim() };
  if (raw.alias !== undefined) {
    if (typeof raw.alias !== "string" || raw.alias.trim().length === 0) {
      throw new Error(`sources[${index}].alias must be a non-empty string`);
    }
    spec.alias = raw.alias.trim();
  }
  if (raw.ref !== undefined) {
    if (typeof raw.ref !== "string" || raw.ref.trim().length === 0) {
      throw new Error(`sources[${index}].ref must be a non-empty string`);
    }
    spec.ref = raw.ref.trim();
  }
  for (const key of ["profiles", "plugins", "skills", "exclude", "whenProfiles"] as const) {
    if (raw[key] !== undefined) {
      if (!isStringArray(raw[key])) {
        throw new Error(`sources[${index}].${key} must be a string array`);
      }
      spec[key] = raw[key];
    }
  }
  if (raw.claudePlugins !== undefined) {
    if (typeof raw.claudePlugins === "boolean" || isStringArray(raw.claudePlugins)) {
      spec.claudePlugins = raw.claudePlugins;
    } else {
      throw new Error(`sources[${index}].claudePlugins must be a boolean or string array`);
    }
  }
  return spec;
}

export function validateConfig(raw: unknown): SksyncConfig {
  if (!isRecord(raw)) {
    throw new Error("Config must be a JSON object");
  }
  if (raw.version !== 1) {
    throw new Error(`Unsupported config version: ${String(raw.version)} (expected 1)`);
  }
  if (!isStringArray(raw.harnesses) || raw.harnesses.length === 0) {
    throw new Error("harnesses must be a non-empty array of harness names");
  }
  const harnesses = [...new Set(raw.harnesses.map(assertHarnessName))];

  if (!Array.isArray(raw.sources)) {
    throw new Error("sources must be an array");
  }
  const sources = raw.sources.map((entry, idx) => validateSourceSpec(entry, idx));

  const config: SksyncConfig = {
    version: 1,
    harnesses,
    sources,
  };
  if (typeof raw.$schema === "string") config.$schema = raw.$schema;
  if (raw.profiles !== undefined) {
    if (!isStringArray(raw.profiles)) throw new Error("profiles must be a string array");
    config.profiles = raw.profiles;
  }
  if (raw.exclude !== undefined) {
    if (!isStringArray(raw.exclude)) throw new Error("exclude must be a string array");
    config.exclude = raw.exclude;
  }
  if (raw.projectExternalSkills !== undefined) {
    if (typeof raw.projectExternalSkills !== "boolean") {
      throw new Error("projectExternalSkills must be a boolean");
    }
    config.projectExternalSkills = raw.projectExternalSkills;
  }
  return config;
}

export function loadConfig(configPath: string): SksyncConfig {
  if (!existsSync(configPath)) {
    throw new Error(
      `Config not found at ${configPath}. Run "sksync init" to create one.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return validateConfig(parsed);
}

export function saveConfig(configPath: string, config: SksyncConfig): void {
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

/**
 * Find optional repo-local `.sksync.json` walking upward from cwd to filesystem root.
 * Follows Uber's layered config model: repo layer adds sources/profiles/exclusions, never removes user sources.
 */
export function findProjectConfig(startDir: string): string | null {
  let current = resolve(startDir);
  while (true) {
    const candidate = join(current, ".sksync.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function mergeLayeredConfig(
  base: SksyncConfig,
  projectOverlayPath: string | null,
  cliProfiles?: string[],
): SksyncConfig {
  let profiles = [...(base.profiles ?? [])];
  let sources = [...base.sources];
  let exclude = [...(base.exclude ?? [])];
  let harnesses = [...base.harnesses];

  if (projectOverlayPath && existsSync(projectOverlayPath)) {
    const raw = JSON.parse(readFileSync(projectOverlayPath, "utf8")) as unknown;
    if (!isRecord(raw)) {
      throw new Error(`Project overlay ${projectOverlayPath} must be a JSON object`);
    }
    if (raw.profiles !== undefined) {
      if (!isStringArray(raw.profiles)) {
        throw new Error(`${projectOverlayPath}: profiles must be a string array`);
      }
      profiles = [...new Set([...profiles, ...raw.profiles])];
    }
    if (raw.harnesses !== undefined) {
      if (!isStringArray(raw.harnesses)) {
        throw new Error(`${projectOverlayPath}: harnesses must be a string array`);
      }
      harnesses = [...new Set([...harnesses, ...raw.harnesses.map(assertHarnessName)])];
    }
    if (raw.sources !== undefined) {
      if (!Array.isArray(raw.sources)) {
        throw new Error(`${projectOverlayPath}: sources must be an array`);
      }
      const extraSources = raw.sources.map((entry, idx) => validateSourceSpec(entry, idx));
      // Repo sources append after user sources unless same repo isn't already present
      for (const extra of extraSources) {
        if (!sources.some((s) => s.repo === extra.repo && (s.ref ?? "") === (extra.ref ?? ""))) {
          sources.push(extra);
        }
      }
    }
    if (raw.exclude !== undefined) {
      if (!isStringArray(raw.exclude)) {
        throw new Error(`${projectOverlayPath}: exclude must be a string array`);
      }
      exclude = [...new Set([...exclude, ...raw.exclude])];
    }
  }

  if (cliProfiles && cliProfiles.length > 0) {
    profiles = [...new Set(cliProfiles)];
  }

  return {
    ...base,
    harnesses,
    profiles,
    sources,
    exclude,
  };
}

export function loadLockfile(lockPath: string): SksyncLockfile {
  if (!existsSync(lockPath)) {
    return { version: 1, sources: {} };
  }
  const raw = JSON.parse(readFileSync(lockPath, "utf8")) as unknown;
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.sources)) {
    throw new Error(`Invalid lockfile at ${lockPath}`);
  }
  return raw as SksyncLockfile;
}

export function saveLockfile(lockPath: string, lock: SksyncLockfile): void {
  mkdirSync(dirname(lockPath), { recursive: true });
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
}

export function loadState(statePath: string): SksyncState {
  if (!existsSync(statePath)) {
    return { version: 1, canonicalLinks: {}, harnessLinks: {} };
  }
  const raw = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
  if (!isRecord(raw) || raw.version !== 1) {
    return { version: 1, canonicalLinks: {}, harnessLinks: {} };
  }
  const canonicalLinks = isRecord(raw.canonicalLinks)
    ? (raw.canonicalLinks as SksyncState["canonicalLinks"])
    : {};
  const harnessLinks = isRecord(raw.harnessLinks)
    ? (raw.harnessLinks as SksyncState["harnessLinks"])
    : {};
  return { version: 1, canonicalLinks, harnessLinks };
}

export function saveState(statePath: string, state: SksyncState): void {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}
