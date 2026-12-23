import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { LockSourceEntry, SourceSpec } from "./types";

export type NormalizedRepo =
  | { kind: "local"; localPath: string; cacheKey: string; url: string }
  | { kind: "git"; url: string; cacheKey: string };

/**
 * Normalize a source repo specifier into either a local directory or a git clone URL.
 */
export function normalizeRepo(repo: string, homeDir: string): NormalizedRepo {
  const trimmed = repo.trim();

  if (trimmed.startsWith("~/")) {
    const abs = resolve(homeDir, trimmed.slice(2));
    return classifyLocalOrGit(abs);
  }
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    const abs = resolve(trimmed);
    return classifyLocalOrGit(abs);
  }
  if (trimmed.startsWith("file://")) {
    const slug = trimmed.replace(/^file:\/\//, "").replace(/[^a-zA-Z0-9._/-]/g, "_").replace(/^\/+/, "");
    return { kind: "git", url: trimmed, cacheKey: join("file", slug.replace(/\.git$/, "")) };
  }

  // GitHub shorthand: owner/repo
  const ghMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (ghMatch) {
    const owner = ghMatch[1]!;
    const name = ghMatch[2]!;
    return {
      kind: "git",
      url: `https://github.com/${owner}/${name}.git`,
      cacheKey: join("github.com", owner, name),
    };
  }

  // SSH URL: git@host:owner/repo.git
  const sshMatch = trimmed.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (sshMatch) {
    const host = sshMatch[1]!;
    const slug = sshMatch[2]!;
    return {
      kind: "git",
      url: trimmed,
      cacheKey: join(host, slug),
    };
  }

  // HTTP(S) URL
  if (/^https?:\/\//.test(trimmed)) {
    const parsed = new URL(trimmed);
    const slug = parsed.pathname.replace(/^\/+/, "").replace(/\.git$/, "");
    return {
      kind: "git",
      url: trimmed,
      cacheKey: join(parsed.hostname, slug),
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
    const slug = absPath.replace(/^\/+/, "").replace(/\.git$/, "");
    return { kind: "git", url: `file://${absPath}`, cacheKey: join("local-git", slug) };
  }
  return {
    kind: "local",
    localPath: absPath,
    cacheKey: absPath,
    url: absPath,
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

function worktreeKeyFor(commit: string, sparsePaths?: readonly string[]): string {
  if (!sparsePaths || sparsePaths.length === 0) return commit;
  const canonical = [...new Set(sparsePaths)].sort().join("\0");
  const digest = createHash("sha256").update(canonical).digest("hex").slice(0, 8);
  return `${commit}-${digest}`;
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
  const checkoutPath = join(checkoutsDir, cacheKey, worktreeKeyFor(commit, sparsePaths));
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
  const hasSparse = Boolean(sparsePaths && sparsePaths.length > 0);
  const wtArgs = ["worktree", "add", "--detach"];
  if (hasSparse) wtArgs.push("--no-checkout");
  wtArgs.push(checkoutPath, commit);
  runGit(wtArgs, repoDir);

  if (hasSparse) {
    try {
      runGit(["sparse-checkout", "set", "--cone", ...sparsePaths!], checkoutPath);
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
 * Protects everything referenced by `keepLocalPaths`.
 */
export function pruneStoreCache(options: {
  reposDir: string;
  checkoutsDir: string;
  keepLocalPaths: ReadonlySet<string>;
  dryRun: boolean;
}): { removedCheckouts: string[]; removedRepos: string[]; reclaimedBytes: number } {
  const { reposDir, checkoutsDir, dryRun } = options;
  const keepResolved = new Set([...options.keepLocalPaths].map((p) => resolve(p)));

  const liveRepoRoots = new Set<string>();
  const reposRootResolved = resolve(reposDir);
  const checkoutsRootResolved = resolve(checkoutsDir);

  for (const p of keepResolved) {
    if (p.startsWith(reposRootResolved + "/")) {
      liveRepoRoots.add(p);
    } else if (p.startsWith(checkoutsRootResolved + "/")) {
      const rel = p.slice(checkoutsRootResolved.length + 1);
      const parts = rel.split("/");
      if (parts.length >= 2) {
        const cacheKey = parts.slice(0, -1).join("/");
        liveRepoRoots.add(join(reposRootResolved, cacheKey));
      }
    }
  }

  const removedCheckouts: string[] = [];
  const removedRepos: string[] = [];
  let reclaimedBytes = 0;

  const walkCheckouts = (dir: string, depth: number): void => {
    if (!existsSync(dir) || depth > 20) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = resolve(dir, entry.name);
      if (existsSync(join(full, ".git"))) {
        if (!keepResolved.has(full)) {
          reclaimedBytes += dirSizeBytes(full);
          removedCheckouts.push(full);
          if (!dryRun) {
            const rel = full.slice(checkoutsRootResolved.length + 1);
            const parts = rel.split("/");
            const cacheKey = parts.slice(0, -1).join("/");
            const ownerRepo = join(reposRootResolved, cacheKey);
            if (existsSync(join(ownerRepo, ".git"))) {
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
        if (!liveRepoRoots.has(full)) {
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
  const normalized = normalizeRepo(spec.repo, options.homeDir);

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
      lockEntry: {
        repo: spec.repo,
        url: normalized.url,
        ref: spec.ref,
        commit,
        localPath: normalized.localPath,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  const dest = join(options.reposDir, normalized.cacheKey);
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
        ? join(options.checkoutsDir!, normalized.cacheKey, pinnedCommit)
        : dest;
    return {
      localPath: previewPath,
      action: "cloned",
      lockEntry: {
        repo: spec.repo,
        url: normalized.url,
        ref: spec.ref,
        commit: pinnedCommit ?? "pending",
        localPath: previewPath,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  let action: MaterializedSource["action"] = "cached";
  let didFetch = false;

  if (!alreadyCloned) {
    if (options.offline) {
      throw new Error(`Source "${spec.repo}" is not cached locally and --offline was set.`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    const hasSparse = Boolean(spec.sparsePaths && spec.sparsePaths.length > 0);
    const cloneArgs = ["clone", "--depth", "1"];
    if (usePinned || hasSparse) {
      cloneArgs.push("--no-checkout");
    }
    if (hasSparse) {
      cloneArgs.push("--filter=blob:none", "--sparse");
    }
    if (spec.ref && !/^[0-9a-f]{7,40}$/i.test(spec.ref)) {
      cloneArgs.push("--branch", spec.ref);
    }
    cloneArgs.push(normalized.url, dest);
    runGit(cloneArgs);

    if (hasSparse && !usePinned) {
      runGit(["sparse-checkout", "set", "--cone", ...spec.sparsePaths!], dest);
      runGit(["checkout", "--detach", "HEAD"], dest);
    }

    const targetRef =
      pinnedCommit ?? (spec.ref && /^[0-9a-f]{7,40}$/i.test(spec.ref) ? spec.ref : undefined);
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
      if (spec.sparsePaths && spec.sparsePaths.length > 0 && !usePinned) {
        runGit(["sparse-checkout", "set", "--cone", ...spec.sparsePaths], dest);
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
    } else if (spec.ref && /^[0-9a-f]{7,40}$/i.test(spec.ref)) {
      resolvedCommit = spec.ref;
    } else {
      resolvedCommit = runGit(["rev-parse", "HEAD"], dest);
    }

    if (options.dryRun) {
      const previewPath = join(
        options.checkoutsDir!,
        normalized.cacheKey,
        worktreeKeyFor(resolvedCommit, spec.sparsePaths),
      );
      return {
        localPath: previewPath,
        action,
        lockEntry: {
          repo: spec.repo,
          url: normalized.url,
          ref: spec.ref,
          commit: resolvedCommit,
          localPath: previewPath,
          updatedAt: new Date().toISOString(),
        },
      };
    }

    const checkoutPath = ensurePinnedWorktree({
      repoDir: dest,
      checkoutsDir: options.checkoutsDir!,
      cacheKey: normalized.cacheKey,
      commit: resolvedCommit,
      sparsePaths: spec.sparsePaths,
      offline: options.offline,
    });
    return {
      localPath: checkoutPath,
      action,
      lockEntry: {
        repo: spec.repo,
        url: normalized.url,
        ref: spec.ref,
        commit: resolvedCommit,
        localPath: checkoutPath,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  // Global scope reads `dest` directly — materialize its working tree if it was previously cloned with --no-checkout
  if (!options.dryRun && existsSync(join(dest, ".git"))) {
    const entries = readdirSync(dest);
    if (entries.length === 1 && entries[0] === ".git") {
      if (spec.sparsePaths && spec.sparsePaths.length > 0) {
        runGit(["sparse-checkout", "set", "--cone", ...spec.sparsePaths], dest);
      }
      runGit(["checkout", "--detach", "HEAD"], dest);
    }
  }

  resolvedCommit = runGit(["rev-parse", "HEAD"], dest);
  return {
    localPath: dest,
    action,
    lockEntry: {
      repo: spec.repo,
      url: normalized.url,
      ref: spec.ref,
      commit: resolvedCommit,
      localPath: dest,
      updatedAt: new Date().toISOString(),
    },
  };
}
