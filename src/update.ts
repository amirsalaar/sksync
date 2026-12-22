import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_SLUG = "amirsalaar/sksync";
export const NPM_PACKAGE = "sksync-cli";
const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
const LATEST_NPM_API = `https://registry.npmjs.org/${NPM_PACKAGE}/latest`;
const SUCCESS_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_BACKOFF_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 1500;
const VALID_REF_RE = /^[a-zA-Z0-9._/-]+$/;

export type UpdateCache = {
  checkedAt: number;
  latestVersion?: string;
  releaseUrl?: string;
  failed?: boolean;
};

export type SemverTuple = [number, number, number];

export function parseSemver(raw: string): SemverTuple | null {
  const cleaned = raw.trim().replace(/^v/i, "");
  // Ignore pre-release / build suffixes when deciding whether to nag
  const m = cleaned.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return false;
  if (a[0] !== b[0]) return a[0] > b[0];
  if (a[1] !== b[1]) return a[1] > b[1];
  return a[2] > b[2];
}

export function isTruthyEnv(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  return v !== "" && v !== "0" && v !== "false" && v !== "no";
}

export function shouldCheckForUpdates(options: {
  command: string;
  flags: ReadonlySet<string>;
  env: NodeJS.ProcessEnv;
  isStderrTTY?: boolean;
}): boolean {
  const { command, flags, env } = options;
  if (command === "self-update" || command === "help") return false;
  if (flags.has("--help") || flags.has("--version") || flags.has("--json") || flags.has("--offline")) {
    return false;
  }
  if (isTruthyEnv(env.CI) || isTruthyEnv(env.SKSYNC_NO_UPDATE_CHECK)) return false;
  const isTTY = options.isStderrTTY ?? Boolean(process.stderr.isTTY);
  return isTTY;
}

export function updateCachePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = resolve(env.HOME?.trim() || homedir());
  const cacheRoot = env.XDG_CACHE_HOME?.trim()
    ? resolve(env.XDG_CACHE_HOME)
    : join(home, ".cache");
  return join(cacheRoot, "sksync", "update-check.json");
}

function readCache(cacheFile: string): UpdateCache | null {
  try {
    if (!existsSync(cacheFile)) return null;
    const raw = JSON.parse(readFileSync(cacheFile, "utf8")) as unknown;
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.checkedAt !== "number") return null;
    return {
      checkedAt: rec.checkedAt,
      latestVersion: typeof rec.latestVersion === "string" ? rec.latestVersion : undefined,
      releaseUrl: typeof rec.releaseUrl === "string" ? rec.releaseUrl : undefined,
      failed: rec.failed === true,
    };
  } catch {
    return null;
  }
}

function writeCache(cacheFile: string, data: UpdateCache): void {
  try {
    mkdirSync(dirname(cacheFile), { recursive: true });
    writeFileSync(cacheFile, `${JSON.stringify(data)}\n`, "utf8");
  } catch {
    // Ignore cache write errors (e.g. read-only filesystem)
  }
}

export type LatestRelease = {
  tagName: string;
  version: string;
  htmlUrl: string;
};

export async function fetchLatestNpmRelease(
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<LatestRelease | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(LATEST_NPM_API, {
      headers: { Accept: "application/json", "User-Agent": "sksync" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    const version = typeof data.version === "string" ? data.version.trim() : "";
    if (!version || !parseSemver(version)) return null;
    return {
      tagName: `v${version}`,
      version,
      htmlUrl: `https://www.npmjs.com/package/${NPM_PACKAGE}/v/${version}`,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function pickNewestRelease(
  candidates: ReadonlyArray<LatestRelease | null>,
): LatestRelease | null {
  let best: LatestRelease | null = null;
  for (const cand of candidates) {
    if (!cand || !parseSemver(cand.version)) continue;
    if (!best || isNewerVersion(cand.version, best.version)) {
      best = cand;
    }
  }
  return best;
}

export async function fetchLatestRelease(timeoutMs: number = FETCH_TIMEOUT_MS): Promise<LatestRelease | null> {
  const fetchGithub = async (): Promise<LatestRelease | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(LATEST_RELEASE_API, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "sksync" },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as Record<string, unknown>;
      const tagName = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
      const htmlUrl =
        typeof data.html_url === "string"
          ? data.html_url
          : `https://github.com/${REPO_SLUG}/releases/tag/${tagName}`;
      if (!tagName || !parseSemver(tagName)) return null;
      return { tagName, version: tagName.replace(/^v/i, ""), htmlUrl };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  // Check both GitHub Releases and npm in parallel so updates work even if macOS release signing is queued
  const [gh, npm] = await Promise.all([fetchGithub(), fetchLatestNpmRelease(timeoutMs)]);
  return pickNewestRelease([gh, npm]);
}

export async function checkForUpdateNotice(options: {
  currentVersion: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
  fetcher?: () => Promise<LatestRelease | null>;
}): Promise<string | null> {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now();
  const cacheFile = updateCachePath(env);
  const cached = readCache(cacheFile);

  if (cached) {
    const ttl = cached.failed ? FAILURE_BACKOFF_MS : SUCCESS_TTL_MS;
    if (now - cached.checkedAt < ttl) {
      if (cached.latestVersion && isNewerVersion(cached.latestVersion, options.currentVersion)) {
        const url = cached.releaseUrl ?? `https://github.com/${REPO_SLUG}/releases/tag/v${cached.latestVersion}`;
        return formatUpdateNotice(options.currentVersion, cached.latestVersion, url);
      }
      return null;
    }
  }

  const release = await (options.fetcher ? options.fetcher() : fetchLatestRelease());
  if (!release) {
    writeCache(cacheFile, { checkedAt: now, failed: true });
    return null;
  }

  writeCache(cacheFile, {
    checkedAt: now,
    latestVersion: release.version,
    releaseUrl: release.htmlUrl,
    failed: false,
  });

  if (isNewerVersion(release.version, options.currentVersion)) {
    return formatUpdateNotice(options.currentVersion, release.version, release.htmlUrl);
  }
  return null;
}

export function formatUpdateNotice(current: string, latest: string, url: string): string {
  return `Update available: sksync ${current} -> ${latest}. Run "sksync self-update" (${url})`;
}

export function validateRef(ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith("-") || !VALID_REF_RE.test(trimmed)) {
    throw new Error(`Invalid git ref "${ref}". Use a tag, branch, or commit SHA.`);
  }
  return trimmed;
}

async function verifyRefExists(ref: string, timeoutMs: number = 5000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(
      `https://api.github.com/repos/${REPO_SLUG}/commits/${encodeURIComponent(ref)}`,
      {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "sksync" },
        signal: controller.signal,
      },
    );
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export type InstallMethod = "bun-global" | "npm-global" | "pnpm-global" | "other";

export function detectInstallMethod(metaPath: string = fileURLToPath(import.meta.url)): InstallMethod {
  // Compiled Bun standalone binaries run from virtual /$bunfs/ path
  if (metaPath.startsWith("/$bunfs/")) return "other";
  if (
    metaPath.includes("install/global/node_modules/sksync-cli") ||
    metaPath.includes("install/global/node_modules/sksync")
  ) {
    return "bun-global";
  }
  if (metaPath.includes("pnpm/global") && metaPath.includes("sksync-cli")) {
    return "pnpm-global";
  }
  if (
    (metaPath.includes("/lib/node_modules/sksync-cli") ||
      metaPath.includes("/node_modules/sksync-cli")) &&
    !metaPath.includes("/_npx/")
  ) {
    return "npm-global";
  }
  return "other";
}

export function detectBunGlobalInstall(metaPath: string = fileURLToPath(import.meta.url)): boolean {
  return detectInstallMethod(metaPath) === "bun-global";
}

export async function runSelfUpdate(options: {
  currentVersion: string;
  explicitRef?: string;
  env?: NodeJS.ProcessEnv;
  metaPath?: string;
}): Promise<number> {
  const env = options.env ?? process.env;
  const metaPath = options.metaPath ?? fileURLToPath(import.meta.url);
  const method = detectInstallMethod(metaPath);

  let targetRef: string;
  if (options.explicitRef) {
    targetRef = validateRef(options.explicitRef);
    const exists = await verifyRefExists(targetRef);
    if (!exists) {
      throw new Error(`Ref "${targetRef}" could not be verified on github.com/${REPO_SLUG}. Aborting update.`);
    }
  } else {
    const latest = await fetchLatestRelease(5000);
    if (!latest) {
      throw new Error(`Could not fetch latest release from GitHub or npm. Pass --ref <tag|main> to update explicitly.`);
    }
    if (!isNewerVersion(latest.version, options.currentVersion)) {
      console.log(`sksync ${options.currentVersion} is already up to date (latest: ${latest.tagName}).`);
      return 0;
    }
    targetRef = latest.tagName;
  }

  if (method === "other") {
    console.log(
      `Current sksync is not a global Bun/npm/pnpm install (${metaPath}).\n` +
        `Update manually with:\n` +
        `  npm install -g ${NPM_PACKAGE}@latest\n` +
        `  pnpm add -g ${NPM_PACKAGE}@latest\n` +
        `  bun remove -g ${NPM_PACKAGE} && bun add -g github:${REPO_SLUG}#${targetRef}\n` +
        `or download release ${targetRef} from https://github.com/${REPO_SLUG}/releases`,
    );
    return 1;
  }

  const targetVersion = targetRef.replace(/^v/i, "");
  const rollbackRef = `v${options.currentVersion}`;
  console.log(`Updating sksync ${options.currentVersion} -> ${targetRef} (${method})...`);

  if (method === "npm-global" || method === "pnpm-global") {
    const isNpm = method === "npm-global";
    const bin = isNpm ? "npm" : "pnpm";
    const baseArgs = isNpm ? ["install", "-g", "--prefer-online"] : ["add", "-g"];
    const spec = options.explicitRef && !parseSemver(targetRef)
      ? `github:${REPO_SLUG}#${targetRef}`
      : `${NPM_PACKAGE}@${targetVersion}`;
    try {
      execFileSync(bin, [...baseArgs, spec], { env, stdio: "inherit" });
    } catch {
      console.error(
        `Install of ${spec} failed (if just released, npm CDN may still be propagating — retry in ~1 minute).\n` +
          `Attempting rollback to ${NPM_PACKAGE}@${options.currentVersion}...`,
      );
      try {
        execFileSync(bin, [...(isNpm ? ["install", "-g"] : ["add", "-g"]), `${NPM_PACKAGE}@${options.currentVersion}`], {
          env,
          stdio: "inherit",
        });
      } catch {
        console.error(`Rollback failed. Recover manually with: ${bin} ${baseArgs.join(" ")} ${NPM_PACKAGE}@latest`);
      }
      return 1;
    }
  } else {
    try {
      execFileSync("bun", ["remove", "-g", NPM_PACKAGE], { env, stdio: "ignore" });
    } catch {
      // Also tolerate legacy unscoped "sksync" package name during transition
    }
    try {
      execFileSync("bun", ["remove", "-g", "sksync"], { env, stdio: "ignore" });
    } catch {
      // Ignore if not installed under legacy name
    }

    try {
      execFileSync("bun", ["add", "-g", `github:${REPO_SLUG}#${targetRef}`], {
        env,
        stdio: "inherit",
      });
    } catch {
      console.error(`Install of ${targetRef} failed. Attempting rollback to ${rollbackRef}...`);
      try {
        execFileSync("bun", ["add", "-g", `github:${REPO_SLUG}#${rollbackRef}`], {
          env,
          stdio: "inherit",
        });
        console.error(`Rolled back to ${rollbackRef}.`);
      } catch {
        console.error(
          `Rollback failed. Recover manually with: bun add -g github:${REPO_SLUG}#main`,
        );
      }
      return 1;
    }
  }

  // Verify the newly installed binary version rather than printing the stale in-memory VERSION
  try {
    const verified = execFileSync("sksync", ["--version"], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    console.log(`Updated sksync to ${verified}.`);
  } catch {
    console.log(`Installed ${targetRef}. Run "sksync --version" to verify.`);
  }
  return 0;
}
