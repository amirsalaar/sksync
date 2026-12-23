export type InstallScope = "global" | "project";

export type HarnessName =
  | "codex"
  | "claude-code"
  | "pi"
  | "hermes"
  | "cursor"
  | "opencode"
  | "antigravity"
  | "github-copilot";

export const ALL_HARNESSES: readonly HarnessName[] = [
  "codex",
  "claude-code",
  "pi",
  "hermes",
  "cursor",
  "opencode",
  "antigravity",
  "github-copilot",
] as const;

export type NativePluginsConfig = {
  claude?: string[] | boolean;
  antigravity?: string[] | boolean;
  codex?: string[] | boolean;
};

export type SourceSpec = {
  /** Short alias for referencing this source (defaults to repo name). */
  alias?: string;
  /** GitHub shorthand ("owner/repo"), git URL, or local directory path. */
  repo: string;
  /** Optional git branch, tag, or commit SHA. */
  ref?: string;
  /** Optional sparse-checkout paths for large monorepos (e.g. ["skills/anarlog"]). */
  sparsePaths?: string[];
  /** Optional named profiles declared in the marketplace catalog. */
  profiles?: string[];
  /** Explicit plugin names to include (skills symlinked + optional native plugin install). */
  plugins?: string[];
  /** Explicit skill names or globs to include (defaults to all discovered skills when no profiles/plugins/skills filter is given). */
  skills?: string[];
  /** Skill names to exclude from this source. */
  exclude?: string[];
  /** Whether to also install matching Claude plugins via `claude plugin` for hooks/agents/commands/MCPs. */
  claudePlugins?: string[] | boolean;
  /** Per-harness native plugin opt-in (only installs plugins with non-skill components when set to true). */
  nativePlugins?: NativePluginsConfig;
  /** Optional machine tags that gate this source (always active when omitted). */
  whenTags?: string[];
};

export type SksyncConfig = {
  $schema?: string;
  version: 1;
  /** Harnesses to project into. */
  harnesses: HarnessName[];
  /** Active machine tags (e.g., ["work", "frontend"]). */
  tags?: string[];
  /** Ordered list of sources. Earlier entries win on skill name conflicts unless excluded. */
  sources: SourceSpec[];
  /** Global skill exclusions applied across all sources. */
  exclude?: string[];
  /** Whether to project unmanaged skills already in ~/.agents/skills into symlink-based harnesses (Claude/Cursor/OpenCode). Default: true. */
  projectExternalSkills?: boolean;
};

export type MarketplaceProfile = {
  description?: string;
  plugins?: string[];
  skills?: string[];
  exclude?: string[];
  claudePlugins?: string[];
  antigravityPlugins?: string[];
  codexPlugins?: string[];
};

export type DiscoveredSkill = {
  name: string;
  description: string;
  /** Absolute path to the skill directory inside the repo store (or local checkout). */
  dirPath: string;
  /** Relative path inside the source repository. */
  relPath: string;
  /** Owning plugin name if bundled inside a plugin, otherwise null. */
  plugin: string | null;
  /** Line count of SKILL.md for hygiene checks. */
  lineCount: number;
};

export type DiscoveredPlugin = {
  name: string;
  version?: string;
  description?: string;
  dirPath: string;
  relPath: string;
  skills: DiscoveredSkill[];
  hasClaudeNative: boolean;
  hasAntigravityNonSkill: boolean;
  hasCodexNonSkill: boolean;
  hasMcp: boolean;
};

export type DiscoveredRepo = {
  marketplaceName: string | null;
  claudeMarketplaceName?: string | null;
  codexMarketplaceName?: string | null;
  rootPath: string;
  plugins: DiscoveredPlugin[];
  standaloneSkills: DiscoveredSkill[];
  profiles: Record<string, MarketplaceProfile>;
};

export type ResolvedSkill = {
  name: string;
  description: string;
  sourceAlias: string;
  sourceRepo: string;
  plugin: string | null;
  targetDir: string;
  lineCount: number;
};

export type ResolvedClaudePlugin = {
  marketplaceName: string;
  marketplaceSource: string;
  pluginName: string;
  skillNames: string[];
};

export type ResolvedAntigravityPlugin = {
  marketplaceName: string | null;
  pluginName: string;
  dirPath: string;
  skillNames: string[];
};

export type ResolvedCodexPlugin = {
  marketplaceName: string;
  marketplaceSource: string;
  pluginName: string;
  skillNames: string[];
  hasNonSkill: boolean;
};

export type ConflictNotice = {
  skillName: string;
  winnerSource: string;
  skippedSource: string;
};

export type ResolutionResult = {
  skills: ResolvedSkill[];
  claudePlugins: ResolvedClaudePlugin[];
  antigravityPlugins: ResolvedAntigravityPlugin[];
  codexPlugins: ResolvedCodexPlugin[];
  conflicts: ConflictNotice[];
  warnings: string[];
};

export type LockSourceEntry = {
  repo: string;
  /** Remote clone URL; omitted for local directory sources in portable v2 lockfiles. */
  url?: string;
  ref?: string;
  commit: string;
  /** Sorted POSIX-relative sparse checkout paths (used to derive local checkout paths portably). */
  sparsePaths?: string[];
  /** Legacy v1 field: accepted on read for backward compatibility, stripped on write. */
  localPath?: string;
  /** Legacy v1 field: omitted in v2 to eliminate cross-machine diff churn. */
  updatedAt?: string;
};

export type SksyncLockfile = {
  version: 1 | 2;
  sources: Record<string, LockSourceEntry>;
};

export type ManagedLinkRecord = {
  target: string;
  sourceAlias: string;
};

export type SksyncState = {
  version: 1;
  /** Managed symlinks inside ~/.agents/skills */
  canonicalLinks: Record<string, ManagedLinkRecord>;
  /** Managed symlinks per harness (e.g. "claude-code" -> { skillName: targetPath }) */
  harnessLinks: Record<string, Record<string, string>>;
  /** Managed plugin directory paths registered in Antigravity plugins.json */
  antigravityPluginPaths?: string[];
  /** Known project roots with .sksync.json (used by `sksync prune` to protect live caches) */
  knownProjects?: string[];
};

export type DoctorSeverity = "error" | "warn" | "info";

export type DoctorIssue = {
  severity: DoctorSeverity;
  code: string;
  harness: string;
  message: string;
  path?: string;
  fix?: string;
};

export type DoctorReport = {
  canonicalSkillCount: number;
  estimatedPromptTokens: number;
  issues: DoctorIssue[];
};
