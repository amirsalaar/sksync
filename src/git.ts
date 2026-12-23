import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import type { RuntimePaths } from "./paths";
import type { LockSourceEntry, SourceSpec } from "./types";

export type NormalizedRepo =
  | { kind: "local"; localPath: string; cacheKey: string }
  | { kind: "git"; url: string; cacheKey: string };

const HEX_COMMIT_RE = /^[0-9a-f]{7,40}$/i;

export function normalizeSparsePaths(sparsePaths?: readonly string[]): string[] | undefined {
  if (!sparsePaths || sparsePaths.length === 0) return undefined;
  const cleaned = new Set<string>();
  for (const raw of sparsePaths) {
    const p = raw.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!p || /^[A-Za-z]:/.test(p)) continue;
    const parts = p.split("/");
    if (parts.some((seg) => seg === "" || seg === "." || seg === "..")) continue;
    cleaned.add(p);
  }
  const sorted = [...cleaned].sort();
  return sorted.length > 0 ? sorted : undefined;
}

function isSafeRelativeCacheKey(cacheKey: string): boolean {
  if (!cacheKey || cacheKey.startsWith("/") || cacheKey.includes("\\") || /^[A-Za-z]:/.test(cacheKey)) {
    return false;
  }
  return cacheKey.split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

function pathKey(p: string): string {
  const r = resolve(p);
  return process.platform === "win32" ? r.toLowerCase() : r;
}

export function isPathInsideRoot(target: string, root: string): boolean {
  const rel = relative(pathKey(root), pathKey(target));
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Normalize a source repo specifier into either a local directory or a git clone URL.
 * `cacheKey` is always POSIX-separated so lockfiles and store lookups stay portable across OSes.
 */
export function normalizeRepo(repo: string, homeDir: string, baseDir?: string): NormalizedRepo {
  const trimmed = repo.trim();

  if (trimmed.startsWith("~/")) {
    const abs = resolve(homeDir, trimmed.slice(2));
    return classifyLocalOrGit(abs);
  }
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    const abs = baseDir ? resolve(baseDir, trimmed) : resolve(trimmed);
    return classifyLocalOrGit(abs);
  }
  if (trimmed.startsWith("/")) {
    const abs = resolve(trimmed);
    return classifyLocalOrGit(abs);
  }
  if (trimmed.startsWith("file://")) {
    const slug = trimmed.replace(/^file:\/\//, "").replace(/[^a-zA-Z0-9._/-]/g, "_").replace(/^\/+/, "");
    return { kind: "git", url: trimmed, cacheKey: posix.join("file", slug.replace(/\.git$/, "")) };
  }

  // GitHub shorthand: owner/repo
  const ghMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (ghMatch) {
    const owner = ghMatch[1]!;
    const name = ghMatch[2]!;
    return {
      kind: "git",
      url: `https://github.com/${owner}/${name}.git`,
      cacheKey: posix.join("github.com", owner, name),
    };
  }

  // SSH URL: git@host:owner/repo.git
  const sshMatch = trimmed.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (sshMatch) {
    const host = sshMatch[1]!;
    const slug = sshMatch[2]!.replace(/^\/+/, "");
    return {
      kind: "git",
      url: trimmed,
      cacheKey: posix.join(host, slug),
    };
  }

  // HTTP(S) URL
  if (/^https?:\/\//.test(trimmed)) {
    const parsed = new URL(trimmed);
    const slug = parsed.pathname.replace(/^\/+/, "").replace(/\.git$/, "");
    return {
      kind: "git",
      url: trimmed,
      cacheKey: posix.join(parsed.hostname, slug),
    };
  }

  throw new Error(`Unsupported source repo format: "${repo}". Use "owner/repo", a git URL, or a local path.`);
}

function classifyLocalOrGit(absPath: string): NormalizedRepo {
  const isBareRepo =
    existsSync(join(absPath, "HEAD")) &&
    existsSync(join(absPath, "objects")) &&
    !existsSync(join(absPath, ".git"));
  if (isBareRepo) {
    const slug = absPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\.git$/, "");
    return { kind: "git", url: `file://${absPath}`, cacheKey: posix.join("local-git", slug) };
  }
  return {
    kind: "local",
    localPath: absPath,
    cacheKey: absPath.replace(/\\/g, "/"),
  };
}

function runGit(args: string[], cwd?: string): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    const stderr =
      error && typeof error === "object" && "stderr" in error
        ? String((error as { stderr: unknown }).stderr).trim()
        : String(error);
    throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
  }
}

export type MaterializeOptions = {
  reposDir: string;
  /** Optional directory for immutable per-SHA worktree checkouts (prevents cross-project lockfile drift). */
  checkoutsDir?: string;
  homeDir: string;
  /** Optional base directory for resolving relative local paths (e.g. project root or config dir). */
  baseDir?: string;
  update: boolean;
  offline: boolean;
  frozenLockfile: boolean;
  /** When true, materialize an immutable per-SHA checkout instead of symlinking into the shared working tree. */
  pinCheckout?: boolean;
  dryRun: boolean;
  existingLock?: LockSourceEntry;
};

export type MaterializedSource = {
  localPath: string;
  lockEntry: LockSourceEntry;
  action: "cloned" | "updated" | "cached" | "local";
};

function cacheKeyToFsPath(root: string, cacheKey: string): string {
  return join(root, ...cacheKey.split("/"));
}

function worktreeKeyFor(commit: string, sparsePaths?: readonly string[]): string {
  const normalizedSparse = normalizeSparsePaths(sparsePaths);
  if (!normalizedSparse || normalizedSparse.length === 0) return commit;
  const canonical = normalizedSparse.join("\0");
  const digest = createHash("sha256").update(canonical).digest("hex").slice(0, 8);
  return `${commit}-${digest}`;
}

/**
 * Derive the local filesystem path for a portable lockfile entry on the current machine.
 * Enforces containment inside `paths.reposDir` or `paths.checkoutsDir` for git entries
 * so untrusted repo `.sksync.lock.json` files cannot traverse outside the store.
 */
export function resolveLockLocalPath(
  entry: LockSourceEntry,
  paths: Pick<RuntimePaths, "home" | "reposDir" | "checkoutsDir">,
  options?: { baseDir?: string; preferPinned?: boolean; fallbackSparsePaths?: readonly string[] },
): string | undefined {
  let normalized: NormalizedRepo;
  try {
    normalized = normalizeRepo(entry.repo, paths.home, options?.baseDir);
  } catch {
    return undefined;
  }

  if (normalized.kind === "local") {
    return existsSync(normalized.localPath) ? normalized.localPath : undefined;
  }

  if (!isSafeRelativeCacheKey(normalized.cacheKey)) return undefined;

  const repoPath = cacheKeyToFsPath(paths.reposDir, normalized.cacheKey);
  if (!isPathInsideRoot(repoPath, paths.reposDir)) return undefined;

  const sparse = normalizeSparsePaths(entry.sparsePaths ?? options?.fallbackSparsePaths);
  const pinnedCandidate = HEX_COMMIT_RE.test(entry.commit)
    ? cacheKeyToFsPath(join(paths.checkoutsDir, ...normalized.cacheKey.split("/")), worktreeKeyFor(entry.commit, sparse))
    : undefined;
  const safePinned =
    pinnedCandidate && isPathInsideRoot(pinnedCandidate, paths.checkoutsDir)
      ? pinnedCandidate
      : undefined;

  const candidates = options?.preferPinned ? [safePinned, repoPath] : [repoPath, safePinned];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }

  // Legacy v1 fallback strictly confined to the current machine's store directories
  if (typeof entry.localPath === "string" && entry.localPath.length > 0) {
    if (
      (isPathInsideRoot(entry.localPath, paths.reposDir) ||
        isPathInsideRoot(entry.localPath, paths.checkoutsDir)) &&
      existsSync(entry.localPath)
    ) {
      return resolve(entry.localPath);
    }
  }
  return undefined;
}

/**
 * Collect exact store paths and `<commit>` prefixes that `pruneStoreCache` must preserve
 * for a single lockfile entry (supports both portable v2 and legacy v1 entries).
 */
export function collectLockKeepPaths(
  entry: LockSourceEntry,
  paths: Pick<RuntimePaths, "home" | "reposDir" | "checkoutsDir">,
  options?: { baseDir?: string; fallbackSparsePaths?: readonly string[] },
): { keepPaths: string[]; keepPrefixes: string[] } {
  const keepPaths: string[] = [];
  const keepPrefixes: string[] = [];

  let normalized: NormalizedRepo;
  try {
    normalized = normalizeRepo(entry.repo, paths.home, options?.baseDir);
  } catch {
    return { keepPaths, keepPrefixes };
  }

  if (normalized.kind === "git" && isSafeRelativeCacheKey(normalized.cacheKey)) {
    const repoPath = cacheKeyToFsPath(paths.reposDir, normalized.cacheKey);
    if (isPathInsideRoot(repoPath, paths.reposDir)) {
      keepPaths.push(repoPath);
    }
    if (HEX_COMMIT_RE.test(entry.commit)) {
      const sparse = normalizeSparsePaths(entry.sparsePaths ?? options?.fallbackSparsePaths);
      const baseCheckoutDir = cacheKeyToFsPath(paths.checkoutsDir, normalized.cacheKey);
      const exactCheckout = join(baseCheckoutDir, worktreeKeyFor(entry.commit, sparse));
      if (isPathInsideRoot(exactCheckout, paths.checkoutsDir)) {
        keepPaths.push(exactCheckout);
      }
      // For legacy entries without sparsePaths, also protect `<commit>-<hash8>` checkouts
      if (!sparse) {
        const prefixPath = join(baseCheckoutDir, entry.commit);
        if (isPathInsideRoot(prefixPath, paths.checkoutsDir)) {
          keepPrefixes.push(prefixPath);
        }
      }
    }
  }

  if (typeof entry.localPath === "string" && entry.localPath.length > 0) {
    if (
      isPathInsideRoot(entry.localPath, paths.reposDir) ||
      isPathInsideRoot(entry.localPath, paths.checkoutsDir)
    ) {
      keepPaths.push(resolve(entry.localPath));
    }
  }

  return { keepPaths, keepPrefixes };
}

function ensurePinnedWorktree(options: {
  repoDir: string;
  checkoutsDir: string;
  cacheKey: string;
  commit: string;
  sparsePaths?: string[];
  offline: boolean;
}): string {
  const { repoDir, checkoutsDir, cacheKey, commit, sparsePaths, offline } = options;
  const normalizedSparse = normalizeSparsePaths(sparsePaths);
  const checkoutPath = join(cacheKeyToFsPath(checkoutsDir, cacheKey), worktreeKeyFor(commit, normalizedSparse));
  if (existsSync(join(checkoutPath, ".git"))) {
    return checkoutPath;
  }

  // Ensure the commit exists locally inside the shared object store
  try {
    runGit(["cat-file", "-e", `${commit}^{commit}`], repoDir);
  } catch {
    if (offline) {
      throw new Error(`Commit ${commit} is not cached in ${repoDir} and --offline was set.`);
    }
    runGit(["fetch", "--depth", "1", "origin", commit], repoDir);
  }

  mkdirSync(dirname(checkoutPath), { recursive: true });
  const hasSparse = Boolean(normalizedSparse && normalizedSparse.length > 0);
  const wtArgs = ["worktree", "add", "--detach"];
  if (hasSparse) wtArgs.push("--no-checkout");
  wtArgs.push(checkoutPath, commit);
  runGit(wtArgs, repoDir);

  if (hasSparse) {
    try {
      runGit(["sparse-checkout", "set", "--cone", ...normalizedSparse!], checkoutPath);
      runGit(["checkout", "--detach", commit], checkoutPath);
    } catch (err) {
      try {
        runGit(["worktree", "remove", "--force", checkoutPath], repoDir);
      } catch {
        rmSync(checkoutPath, { recursive: true, force: true });
      }
      throw err;
    }
  }
  return checkoutPath;
}

function dirSizeBytes(target: string): number {
  let total = 0;
  try {
    const entries = readdirSync(target, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(target, entry.name);
      if (entry.isDirectory()) {
        total += dirSizeBytes(full);
      } else if (entry.isFile()) {
        total += statSync(full).size;
      }
    }
  } catch {
    // Ignore unreadable paths
  }
  return total;
}

/**
 * Remove stale immutable worktrees in `checkoutsDir` and unreferenced clones in `reposDir`.
 * Protects everything referenced by `keepLocalPaths` and optional `keepPrefixes` (`<commit>` or `<commit>-<hash>`).
 */
export function pruneStoreCache(options: {
  reposDir: string;
  checkoutsDir: string;
  keepLocalPaths: ReadonlySet<string>;
  keepPrefixes?: ReadonlySet<string>;
  dryRun: boolean;
}): { removedCheckouts: string[]; removedRepos: string[]; reclaimedBytes: number } {
  const { reposDir, checkoutsDir, dryRun } = options;
  const keepKeys = new Set([...options.keepLocalPaths].map((p) => pathKey(p)));
  const prefixKeys = [...(options.keepPrefixes ?? [])].map((p) => pathKey(p));

  const liveRepoKeys = new Set<string>();
  const reposRootResolved = resolve(reposDir);
  const checkoutsRootResolved = resolve(checkoutsDir);

  const ownerRepoForCheckout = (checkoutPath: string): string | undefined => {
    const rel = relative(checkoutsRootResolved, checkoutPath);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined;
    const parts = rel.split(sep).filter(Boolean);
    if (parts.length < 2) return undefined;
    return join(reposRootResolved, ...parts.slice(0, -1));
  };

  const registerKeep = (p: string): void => {
    if (isPathInsideRoot(p, reposRootResolved)) {
      const rel = relative(reposRootResolved, p);
      // If `p` is a symlink target inside a repo (e.g. repos/github.com/o/r/skills/x), find its owning `.git` root
      let cur = resolve(p);
      while (isPathInsideRoot(cur, reposRootResolved)) {
        if (existsSync(join(cur, ".git"))) {
          liveRepoKeys.add(pathKey(cur));
          return;
        }
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
      if (rel) liveRepoKeys.add(pathKey(p));
    } else if (isPathInsideRoot(p, checkoutsRootResolved)) {
      const owner = ownerRepoForCheckout(p);
      if (owner) liveRepoKeys.add(pathKey(owner));
    }
  };

  for (const p of options.keepLocalPaths) registerKeep(p);
  for (const p of options.keepPrefixes ?? []) registerKeep(p);

  const isCheckoutProtected = (full: string): boolean => {
    const k = pathKey(full);
    if (keepKeys.has(k)) return true;
    // Also protect checkout if a symlink target inside it (e.g. checkouts/.../<sha>/skills/a) is in keepKeys
    for (const kp of keepKeys) {
      if (kp.startsWith(k + sep)) return true;
    }
    return prefixKeys.some((pref) => k === pref || k.startsWith(`${pref}-`));
  };

  const removedCheckouts: string[] = [];
  const removedRepos: string[] = [];
  let reclaimedBytes = 0;

  const walkCheckouts = (dir: string, depth: number): void => {
    if (!existsSync(dir) || depth > 20) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = resolve(dir, entry.name);
      if (existsSync(join(full, ".git"))) {
        if (!isCheckoutProtected(full)) {
          reclaimedBytes += dirSizeBytes(full);
          removedCheckouts.push(full);
          if (!dryRun) {
            const ownerRepo = ownerRepoForCheckout(full);
            if (ownerRepo && existsSync(join(ownerRepo, ".git"))) {
              try {
                runGit(["worktree", "remove", "--force", full], ownerRepo);
                runGit(["worktree", "prune"], ownerRepo);
              } catch {
                rmSync(full, { recursive: true, force: true });
              }
            } else {
              rmSync(full, { recursive: true, force: true });
            }
          }
        }
      } else {
        walkCheckouts(full, depth + 1);
        if (!dryRun) {
          try {
            if (readdirSync(full).length === 0) rmSync(full, { recursive: true, force: true });
          } catch {
            // Ignore
          }
        }
      }
    }
  };
  walkCheckouts(checkoutsRootResolved, 0);

  const walkRepos = (dir: string, depth: number): void => {
    if (!existsSync(dir) || depth > 20) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = resolve(dir, entry.name);
      if (existsSync(join(full, ".git"))) {
        if (!liveRepoKeys.has(pathKey(full))) {
          reclaimedBytes += dirSizeBytes(full);
          removedRepos.push(full);
          if (!dryRun) {
            rmSync(full, { recursive: true, force: true });
          }
        }
      } else {
        walkRepos(full, depth + 1);
        if (!dryRun) {
          try {
            if (readdirSync(full).length === 0) rmSync(full, { recursive: true, force: true });
          } catch {
            // Ignore
          }
        }
      }
    }
  };
  walkRepos(reposRootResolved, 0);

  return { removedCheckouts, removedRepos, reclaimedBytes };
}

export function materializeSource(
  spec: SourceSpec,
  options: MaterializeOptions,
): MaterializedSource {
  const normalized = normalizeRepo(spec.repo, options.homeDir, options.baseDir);
  const normalizedSparse = normalizeSparsePaths(spec.sparsePaths);

  const makePortableLockEntry = (commit: string, url?: string): LockSourceEntry => ({
    repo: spec.repo,
    ...(url ? { url } : {}),
    ...(spec.ref ? { ref: spec.ref } : {}),
    commit,
    ...(normalizedSparse ? { sparsePaths: normalizedSparse } : {}),
  });

  if (normalized.kind === "local") {
    if (!existsSync(normalized.localPath)) {
      throw new Error(`Local source path does not exist: ${normalized.localPath}`);
    }
    let commit = "local";
    if (existsSync(join(normalized.localPath, ".git"))) {
      try {
        commit = runGit(["rev-parse", "HEAD"], normalized.localPath);
      } catch {
        commit = "local";
      }
    }
    return {
      localPath: normalized.localPath,
      action: "local",
      lockEntry: makePortableLockEntry(commit),
    };
  }

  const dest = cacheKeyToFsPath(options.reposDir, normalized.cacheKey);
  const usePinned = Boolean(options.pinCheckout && options.checkoutsDir);
  const lockedCommit =
    options.existingLock?.commit && options.existingLock.commit !== "pending"
      ? options.existingLock.commit
      : undefined;
  // Project scope pins to existingLock unless --update is explicitly requested
  const pinnedCommit =
    options.frozenLockfile || (usePinned && !options.update) ? lockedCommit : undefined;
  const alreadyCloned = existsSync(join(dest, ".git"));

  if (options.dryRun && !alreadyCloned) {
    const previewPath =
      usePinned && pinnedCommit
        ? join(cacheKeyToFsPath(options.checkoutsDir!, normalized.cacheKey), worktreeKeyFor(pinnedCommit, normalizedSparse))
        : dest;
    return {
      localPath: previewPath,
      action: "cloned",
      lockEntry: makePortableLockEntry(pinnedCommit ?? "pending", normalized.url),
    };
  }

  let action: MaterializedSource["action"] = "cached";
  let didFetch = false;

  if (!alreadyCloned) {
    if (options.offline) {
      throw new Error(`Source "${spec.repo}" is not cached locally and --offline was set.`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    const hasSparse = Boolean(normalizedSparse && normalizedSparse.length > 0);
    const cloneArgs = ["clone", "--depth", "1"];
    if (usePinned || hasSparse) {
      cloneArgs.push("--no-checkout");
    }
    if (hasSparse) {
      cloneArgs.push("--filter=blob:none", "--sparse");
    }
    if (spec.ref && !HEX_COMMIT_RE.test(spec.ref)) {
      cloneArgs.push("--branch", spec.ref);
    }
    cloneArgs.push(normalized.url, dest);
    runGit(cloneArgs);

    if (hasSparse && !usePinned) {
      runGit(["sparse-checkout", "set", "--cone", ...normalizedSparse!], dest);
      runGit(["checkout", "--detach", "HEAD"], dest);
    }

    const targetRef =
      pinnedCommit ?? (spec.ref && HEX_COMMIT_RE.test(spec.ref) ? spec.ref : undefined);
    if (targetRef && !usePinned) {
      runGit(["fetch", "--depth", "1", "origin", targetRef], dest);
      runGit(["checkout", "--detach", targetRef], dest);
      didFetch = true;
    }
    action = "cloned";
  } else if (options.update || (!usePinned && pinnedCommit) || (usePinned && !pinnedCommit && spec.ref)) {
    if (options.dryRun) {
      action = options.offline ? "cached" : "updated";
    } else if (!options.offline) {
      if (normalizedSparse && normalizedSparse.length > 0 && !usePinned) {
        runGit(["sparse-checkout", "set", "--cone", ...normalizedSparse], dest);
      }
      if (!usePinned && pinnedCommit) {
        runGit(["fetch", "--depth", "1", "origin", pinnedCommit], dest);
        runGit(["checkout", "--detach", pinnedCommit], dest);
        didFetch = true;
        action = "updated";
      } else if (spec.ref) {
        runGit(["fetch", "--depth", "1", "origin", spec.ref], dest);
        if (!usePinned) runGit(["checkout", "--detach", "FETCH_HEAD"], dest);
        didFetch = true;
        action = "updated";
      } else {
        runGit(["fetch", "--depth", "1", "origin", "HEAD"], dest);
        if (!usePinned) runGit(["checkout", "--detach", "FETCH_HEAD"], dest);
        didFetch = true;
        action = "updated";
      }
    }
  }

  // Determine target commit SHA for immutable checkout (project scope) or HEAD (global scope)
  let resolvedCommit: string;
  if (usePinned) {
    if (pinnedCommit) {
      resolvedCommit = pinnedCommit;
    } else if (didFetch) {
      resolvedCommit = runGit(["rev-parse", "FETCH_HEAD"], dest);
    } else if (spec.ref && HEX_COMMIT_RE.test(spec.ref)) {
      resolvedCommit = spec.ref;
    } else {
      resolvedCommit = runGit(["rev-parse", "HEAD"], dest);
    }

    if (options.dryRun) {
      const previewPath = join(
        cacheKeyToFsPath(options.checkoutsDir!, normalized.cacheKey),
        worktreeKeyFor(resolvedCommit, normalizedSparse),
      );
      return {
        localPath: previewPath,
        action,
        lockEntry: makePortableLockEntry(resolvedCommit, normalized.url),
      };
    }

    const checkoutPath = ensurePinnedWorktree({
      repoDir: dest,
      checkoutsDir: options.checkoutsDir!,
      cacheKey: normalized.cacheKey,
      commit: resolvedCommit,
      sparsePaths: normalizedSparse,
      offline: options.offline,
    });
    return {
      localPath: checkoutPath,
      action,
      lockEntry: makePortableLockEntry(resolvedCommit, normalized.url),
    };
  }

  // Global scope reads `dest` directly — materialize its working tree if it was previously cloned with --no-checkout
  if (!options.dryRun && existsSync(join(dest, ".git"))) {
    const entries = readdirSync(dest);
    if (entries.length === 1 && entries[0] === ".git") {
      if (normalizedSparse && normalizedSparse.length > 0) {
        runGit(["sparse-checkout", "set", "--cone", ...normalizedSparse], dest);
      }
      runGit(["checkout", "--detach", "HEAD"], dest);
    }
  }

  resolvedCommit = runGit(["rev-parse", "HEAD"], dest);
  return {
    localPath: dest,
    action,
    lockEntry: makePortableLockEntry(resolvedCommit, normalized.url),
  };
}
