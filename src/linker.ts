import {
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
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

function backupEntry(entryPath: string, backupRoot: string, name: string, dryRun: boolean): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = join(backupRoot, stamp, name);
  if (!dryRun) {
    mkdirSync(dirname(dest), { recursive: true });
    renameSync(entryPath, dest);
  }
  return dest;
}

/**
 * Reconcile managed symlinks inside canonical `~/.agents/skills/`.
 * - Never touches unmanaged third-party skills unless a managed skill claims the same name (in which case the old copy is backed up first).
 * - Prunes previously managed symlinks that are no longer in the desired set.
 */
export function reconcileCanonicalLinks(options: {
  canonicalDir: string;
  backupsDir: string;
  desired: readonly ResolvedSkill[];
  previousManaged: Record<string, ManagedLinkRecord>;
  dryRun: boolean;
}): {
  nextManaged: Record<string, ManagedLinkRecord>;
  changes: LinkChange[];
} {
  const { canonicalDir, backupsDir, desired, previousManaged, dryRun } = options;
  const changes: LinkChange[] = [];
  const nextManaged: Record<string, ManagedLinkRecord> = {};
  const desiredByName = new Map(desired.map((skill) => [skill.name, skill]));

  if (!dryRun) {
    mkdirSync(canonicalDir, { recursive: true });
  }

  // 1. Prune stale previously-managed symlinks no longer in desired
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

  // 2. Ensure every desired skill is symlinked to its exact canonical repo-store dir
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
 * Reconcile downstream symlinks in a harness directory (e.g. ~/.claude/skills, ~/.cursor/skills)
 * pointing to canonical ~/.agents/skills/<name>, skipping excluded names (e.g. plugin-owned skills).
 */
export function reconcileHarnessSymlinks(options: {
  harnessSkillsDir: string;
  desiredLinks: Map<string, string>; // skillName -> canonicalSkillPath
  previousManaged: Record<string, string>;
  dryRun: boolean;
}): {
  nextManaged: Record<string, string>;
  changes: LinkChange[];
} {
  const { harnessSkillsDir, desiredLinks, previousManaged, dryRun } = options;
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

    if (pathEntryExists(linkPath)) {
      const stats = lstatSync(linkPath);
      if (stats.isSymbolicLink()) {
        const currentTarget = resolve(dirname(linkPath), readlinkSync(linkPath));
        if (currentTarget === resolvedTarget) {
          changes.push({ action: "unchanged", name, linkPath, target: resolvedTarget });
          nextManaged[name] = resolvedTarget;
          continue;
        }
        if (!dryRun) {
          unlinkSync(linkPath);
          symlinkSync(resolvedTarget, linkPath, "dir");
        }
        changes.push({ action: "updated", name, linkPath, target: resolvedTarget });
        nextManaged[name] = resolvedTarget;
        continue;
      }
      // Preserve existing user-created real directory in harness dir
      continue;
    }

    if (!dryRun) {
      symlinkSync(resolvedTarget, linkPath, "dir");
    }
    changes.push({ action: "linked", name, linkPath, target: resolvedTarget });
    nextManaged[name] = resolvedTarget;
  }

  return { nextManaged, changes };
}
