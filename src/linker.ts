import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { ManagedLinkRecord, ResolvedSkill } from "./types";

export type LinkChange = {
  action: "linked" | "updated" | "unchanged" | "pruned" | "backed-up";
  name: string;
  linkPath: string;
  target?: string;
  backupPath?: string;
};

function pathEntryExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function isInsideDir(candidate: string, parentDir: string): boolean {
  const rel = relative(resolve(parentDir), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"));
}

function backupEntry(entryPath: string, backupRoot: string, name: string, dryRun: boolean): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = join(backupRoot, stamp, name);
  if (!dryRun) {
    mkdirSync(dirname(dest), { recursive: true });
    try {
      renameSync(entryPath, dest);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EXDEV") {
        cpSync(entryPath, dest, { recursive: true, verbatimSymlinks: true });
        rmSync(entryPath, { recursive: true, force: true });
      } else {
        throw err;
      }
    }
  }
  return dest;
}

/**
 * Reconcile managed symlinks inside canonical `~/.agents/skills/` (or `<repo>/.agents/skills/`).
 * - Never touches unmanaged third-party skills unless a managed skill claims the same name (old copy is backed up first).
 * - Prunes previously managed symlinks that are no longer in the desired set.
 * - Resilient ownership fallback: if `managedStoreRoot` is provided and state was wiped (e.g. `git clean`),
 *   symlinks resolving inside `managedStoreRoot` are still safely recognized and pruned.
 */
export function reconcileCanonicalLinks(options: {
  canonicalDir: string;
  backupsDir: string;
  desired: readonly ResolvedSkill[];
  previousManaged: Record<string, ManagedLinkRecord>;
  managedStoreRoot?: string;
  dryRun: boolean;
}): {
  nextManaged: Record<string, ManagedLinkRecord>;
  changes: LinkChange[];
} {
  const { canonicalDir, backupsDir, desired, previousManaged, managedStoreRoot, dryRun } = options;
  const changes: LinkChange[] = [];
  const nextManaged: Record<string, ManagedLinkRecord> = {};
  const desiredByName = new Map(desired.map((skill) => [skill.name, skill]));

  if (!dryRun) {
    mkdirSync(canonicalDir, { recursive: true });
  }

  // 1a. Prune stale previously-managed symlinks recorded in state
  for (const [name, prev] of Object.entries(previousManaged)) {
    if (desiredByName.has(name)) continue;
    const linkPath = join(canonicalDir, name);
    if (!pathEntryExists(linkPath)) continue;
    const stats = lstatSync(linkPath);
    if (stats.isSymbolicLink()) {
      const currentTarget = resolve(dirname(linkPath), readlinkSync(linkPath));
      if (currentTarget === resolve(prev.target) || !existsSync(linkPath)) {
        if (!dryRun) unlinkSync(linkPath);
        changes.push({ action: "pruned", name, linkPath, target: prev.target });
      }
    }
  }

  // 1b. Resilient fallback: prune orphaned symlinks pointing inside sksync's store even if state.json was wiped
  if (managedStoreRoot && existsSync(canonicalDir)) {
    for (const entry of readdirSync(canonicalDir, { withFileTypes: true })) {
      if (desiredByName.has(entry.name) || entry.name in previousManaged) continue;
      const linkPath = join(canonicalDir, entry.name);
      if (!pathEntryExists(linkPath)) continue;
      const stats = lstatSync(linkPath);
      if (!stats.isSymbolicLink()) continue;
      const currentTarget = resolve(dirname(linkPath), readlinkSync(linkPath));
      if (isInsideDir(currentTarget, managedStoreRoot)) {
        if (!dryRun) unlinkSync(linkPath);
        changes.push({ action: "pruned", name: entry.name, linkPath, target: currentTarget });
      }
    }
  }

  // 2. Ensure every desired skill is symlinked to its exact canonical repo-store/checkout dir
  for (const skill of desired) {
    const linkPath = join(canonicalDir, skill.name);
    const target = resolve(skill.targetDir);

    if (pathEntryExists(linkPath)) {
      const stats = lstatSync(linkPath);
      if (stats.isSymbolicLink()) {
        const currentTarget = resolve(dirname(linkPath), readlinkSync(linkPath));
        if (currentTarget === target) {
          changes.push({ action: "unchanged", name: skill.name, linkPath, target });
          nextManaged[skill.name] = { target, sourceAlias: skill.sourceAlias };
          continue;
        }
        if (!dryRun) {
          unlinkSync(linkPath);
          symlinkSync(target, linkPath, "dir");
        }
        changes.push({ action: "updated", name: skill.name, linkPath, target });
        nextManaged[skill.name] = { target, sourceAlias: skill.sourceAlias };
        continue;
      }

      // Existing non-symlink dir/file: back up cleanly before replacing with symlink
      const backupPath = backupEntry(linkPath, backupsDir, skill.name, dryRun);
      changes.push({ action: "backed-up", name: skill.name, linkPath, backupPath });
      if (!dryRun) {
        symlinkSync(target, linkPath, "dir");
      }
      changes.push({ action: "linked", name: skill.name, linkPath, target });
      nextManaged[skill.name] = { target, sourceAlias: skill.sourceAlias };
      continue;
    }

    if (!dryRun) {
      symlinkSync(target, linkPath, "dir");
    }
    changes.push({ action: "linked", name: skill.name, linkPath, target });
    nextManaged[skill.name] = { target, sourceAlias: skill.sourceAlias };
  }

  return { nextManaged, changes };
}

/**
 * Reconcile downstream symlinks in a harness directory (e.g. ~/.claude/skills or <repo>/.claude/skills).
 * Set `relativeTargets: true` for project scope so links stay portable (e.g. `../../.agents/skills/<skill>`).
 */
export function reconcileHarnessSymlinks(options: {
  harnessSkillsDir: string;
  desiredLinks: Map<string, string>; // skillName -> canonicalSkillPath
  previousManaged: Record<string, string>;
  relativeTargets?: boolean;
  dryRun: boolean;
}): {
  nextManaged: Record<string, string>;
  changes: LinkChange[];
} {
  const { harnessSkillsDir, desiredLinks, previousManaged, relativeTargets, dryRun } = options;
  const changes: LinkChange[] = [];
  const nextManaged: Record<string, string> = {};

  if (!dryRun) {
    mkdirSync(harnessSkillsDir, { recursive: true });
  }

  // 1. Prune previously-managed links that are no longer desired (or now delivered by a plugin)
  for (const [name, prevTarget] of Object.entries(previousManaged)) {
    if (desiredLinks.has(name)) continue;
    const linkPath = join(harnessSkillsDir, name);
    if (!pathEntryExists(linkPath)) continue;
    const stats = lstatSync(linkPath);
    if (stats.isSymbolicLink()) {
      const currentTarget = resolve(dirname(linkPath), readlinkSync(linkPath));
      if (currentTarget === resolve(prevTarget) || !existsSync(linkPath)) {
        if (!dryRun) unlinkSync(linkPath);
        changes.push({ action: "pruned", name, linkPath, target: prevTarget });
      }
    }
  }

  // 2. Link desired entries without clobbering unrelated real directories
  for (const [name, targetPath] of desiredLinks.entries()) {
    const linkPath = join(harnessSkillsDir, name);
    const resolvedTarget = resolve(targetPath);
    const storedLinkTarget = relativeTargets
      ? relative(resolve(harnessSkillsDir), resolvedTarget)
      : resolvedTarget;

    if (pathEntryExists(linkPath)) {
      const stats = lstatSync(linkPath);
      if (stats.isSymbolicLink()) {
        const currentRaw = readlinkSync(linkPath);
        const currentTarget = resolve(dirname(linkPath), currentRaw);
        if (currentTarget === resolvedTarget && currentRaw === storedLinkTarget) {
          changes.push({ action: "unchanged", name, linkPath, target: resolvedTarget });
          nextManaged[name] = resolvedTarget;
          continue;
        }
        if (!dryRun) {
          unlinkSync(linkPath);
          symlinkSync(storedLinkTarget, linkPath, "dir");
        }
        changes.push({ action: "updated", name, linkPath, target: resolvedTarget });
        nextManaged[name] = resolvedTarget;
        continue;
      }
      // Preserve existing user-created real directory in harness dir
      continue;
    }

    if (!dryRun) {
      symlinkSync(storedLinkTarget, linkPath, "dir");
    }
    changes.push({ action: "linked", name, linkPath, target: resolvedTarget });
    nextManaged[name] = resolvedTarget;
  }

  return { nextManaged, changes };
}

const GITIGNORE_START = "# sksync-managed:start";
const GITIGNORE_END = "# sksync-managed:end";

/**
 * Maintain a delimited `# sksync-managed` block in `<repo>/.gitignore` listing ONLY
 * sksync-managed symlinks and `.sksync.state.json`. Repo-authored skills stay tracked!
 */
export function updateManagedGitignore(
  gitignorePath: string,
  managedRelPaths: readonly string[],
  dryRun: boolean,
): boolean {
  const sorted = [...new Set(managedRelPaths)].sort();
  const block =
    sorted.length > 0
      ? [GITIGNORE_START, ...sorted, GITIGNORE_END].join("\n")
      : "";

  const existing = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : "";
  const startIdx = existing.indexOf(GITIGNORE_START);
  const endIdx = existing.indexOf(GITIGNORE_END);

  let next: string;
  if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
    const before = existing.slice(0, startIdx).replace(/\n+$/, "");
    const after = existing.slice(endIdx + GITIGNORE_END.length).replace(/^\n+/, "");
    const parts = [before, block, after].filter(Boolean);
    next = parts.length > 0 ? `${parts.join("\n\n")}\n` : "";
  } else if (block) {
    const trimmed = existing.replace(/\n+$/, "");
    next = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  } else {
    return false;
  }

  if (next === existing) return false;
  if (!dryRun) {
    writeFileSync(gitignorePath, next, "utf8");
  }
  return true;
}
