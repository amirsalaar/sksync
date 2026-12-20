import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { LockSourceEntry, SourceSpec } from "./types";

export type NormalizedRepo =
  | { kind: "local"; localPath: string; cacheKey: string; url: string }
  | { kind: "git"; url: string; cacheKey: string };

/**
 * Normalize a source repo specifier into either a local directory or a git clone URL.
 * Supports:
 *   - "owner/repo" (GitHub shorthand -> https://github.com/owner/repo.git)
 *   - "git@github.com:owner/repo.git"
 *   - "https://github.com/owner/repo[.git]"
 *   - "file:///path/to/repo"
 *   - "/abs/path" or "./rel/path" or "~/path" (local checkout or local bare git repo)
 */
export function normalizeRepo(repo: string, homeDir: string): NormalizedRepo {
  const trimmed = repo.trim();

  if (trimmed.startsWith("~/")) {
    const abs = resolve(homeDir, trimmed.slice(2));
    return classifyLocalOrGit(abs);
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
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
  // Treat bare git repos (*.git or HEAD+objects without working tree) as remote git URLs so tests & bare mirrors clone into repo store.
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
  homeDir: string;
  update: boolean;
  offline: boolean;
  frozenLockfile: boolean;
  dryRun: boolean;
  existingLock?: LockSourceEntry;
};

export type MaterializedSource = {
  localPath: string;
  lockEntry: LockSourceEntry;
  action: "cloned" | "updated" | "cached" | "local";
};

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
  const pinnedCommit = options.frozenLockfile ? options.existingLock?.commit : undefined;
  const alreadyCloned = existsSync(join(dest, ".git"));

  if (options.dryRun && !alreadyCloned) {
    return {
      localPath: dest,
      action: "cloned",
      lockEntry: {
        repo: spec.repo,
        url: normalized.url,
        ref: spec.ref,
        commit: pinnedCommit ?? options.existingLock?.commit ?? "pending",
        localPath: dest,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  let action: MaterializedSource["action"] = "cached";

  if (!alreadyCloned) {
    if (options.offline) {
      throw new Error(`Source "${spec.repo}" is not cached locally and --offline was set.`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    const hasSparse = Boolean(spec.sparsePaths && spec.sparsePaths.length > 0);
    const cloneArgs = ["clone", "--depth", "1"];
    if (hasSparse) {
      cloneArgs.push("--filter=blob:none", "--sparse");
    }
    if (spec.ref && !/^[0-9a-f]{7,40}$/i.test(spec.ref)) {
      cloneArgs.push("--branch", spec.ref);
    }
    cloneArgs.push(normalized.url, dest);
    runGit(cloneArgs);

    if (hasSparse) {
      runGit(["sparse-checkout", "set", "--cone", ...spec.sparsePaths!], dest);
    }

    const targetRef = pinnedCommit ?? (spec.ref && /^[0-9a-f]{7,40}$/i.test(spec.ref) ? spec.ref : undefined);
    if (targetRef) {
      runGit(["fetch", "--depth", "1", "origin", targetRef], dest);
      runGit(["checkout", "--detach", targetRef], dest);
    }
    action = "cloned";
  } else if (options.update || pinnedCommit) {
    if (!options.offline) {
      if (spec.sparsePaths && spec.sparsePaths.length > 0) {
        runGit(["sparse-checkout", "set", "--cone", ...spec.sparsePaths], dest);
      }
      if (pinnedCommit) {
        runGit(["fetch", "--depth", "1", "origin", pinnedCommit], dest);
        runGit(["checkout", "--detach", pinnedCommit], dest);
        action = "updated";
      } else if (spec.ref) {
        runGit(["fetch", "--depth", "1", "origin", spec.ref], dest);
        runGit(["checkout", "--detach", "FETCH_HEAD"], dest);
        action = "updated";
      } else {
        runGit(["fetch", "--depth", "1", "origin", "HEAD"], dest);
        runGit(["checkout", "--detach", "FETCH_HEAD"], dest);
        action = "updated";
      }
    }
  }

  const commit = runGit(["rev-parse", "HEAD"], dest);
  return {
    localPath: dest,
    action,
    lockEntry: {
      repo: spec.repo,
      url: normalized.url,
      ref: spec.ref,
      commit,
      localPath: dest,
      updatedAt: new Date().toISOString(),
    },
  };
}
