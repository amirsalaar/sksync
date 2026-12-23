import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type {
  DiscoveredPlugin,
  DiscoveredRepo,
  DiscoveredSkill,
  MarketplaceProfile,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return isRecord(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Parse YAML frontmatter name and description from a SKILL.md file, supporting
 * single-line quotes as well as YAML folded (>, >-) and literal (|, |-) blocks.
 */
export function parseSkillFrontmatter(skillFilePath: string): {
  name: string;
  description: string;
  lineCount: number;
} {
  const raw = readFileSync(skillFilePath, "utf8");
  const lines = raw.split(/\r?\n/);
  const lineCount = lines.length;
  const fallbackName = basename(resolve(skillFilePath, ".."));

  if (!raw.startsWith("---\n") && !raw.startsWith("---\r\n")) {
    return { name: fallbackName, description: "", lineCount };
  }
  const endIdx = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (endIdx === -1) {
    return { name: fallbackName, description: "", lineCount };
  }

  const fmLines = lines.slice(1, endIdx);
  let name = fallbackName;
  let description = "";

  for (let i = 0; i < fmLines.length; i++) {
    const line = fmLines[i] ?? "";
    const nameMatch = line.match(/^name:\s*(.+)$/);
    if (nameMatch) {
      const val = nameMatch[1]!.trim().replace(/^["'](.*)["']$/, "$1");
      if (val) name = val;
      continue;
    }

    const descMatch = line.match(/^description:\s*(.*)$/);
    if (descMatch) {
      const rest = descMatch[1]!.trim();
      if (rest === ">" || rest === ">-" || rest === "|" || rest === "|-") {
        const blockLines: string[] = [];
        let j = i + 1;
        while (j < fmLines.length) {
          const next = fmLines[j] ?? "";
          if (next.trim() === "") {
            blockLines.push("");
            j++;
            continue;
          }
          if (/^[ \t]+/.test(next)) {
            blockLines.push(next.trim());
            j++;
          } else {
            break;
          }
        }
        description = blockLines.filter(Boolean).join(" ").trim();
        i = j - 1;
      } else {
        description = rest.replace(/^["'](.*)["']$/, "$1");
      }
    }
  }

  return { name, description, lineCount };
}

function scanSkillsDirectory(
  repoRoot: string,
  skillsRoot: string,
  pluginName: string | null,
): DiscoveredSkill[] {
  if (!existsSync(skillsRoot)) return [];
  const entries = readdirSync(skillsRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const found: DiscoveredSkill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
    const dirPath = join(skillsRoot, entry.name);
    const skillFile = join(dirPath, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    const { name, description, lineCount } = parseSkillFrontmatter(skillFile);
    found.push({
      name,
      description,
      dirPath,
      relPath: relative(repoRoot, dirPath),
      plugin: pluginName,
      lineCount,
    });
  }
  return found;
}

function inspectPlugin(repoRoot: string, pluginDir: string, fallbackName: string): DiscoveredPlugin | null {
  if (!existsSync(pluginDir) || !statSync(pluginDir).isDirectory()) return null;

  const portableManifest = readJsonSafe(join(pluginDir, "plugin.json"));
  const claudeManifest = readJsonSafe(join(pluginDir, ".claude-plugin", "plugin.json"));
  const codexManifest = readJsonSafe(join(pluginDir, ".codex-plugin", "plugin.json"));
  const manifest = portableManifest ?? claudeManifest ?? codexManifest;

  const name =
    typeof manifest?.name === "string" && manifest.name.trim().length > 0
      ? manifest.name.trim()
      : fallbackName;
  const version = typeof manifest?.version === "string" ? manifest.version : undefined;
  const description = typeof manifest?.description === "string" ? manifest.description : undefined;

  const skills = [
    ...scanSkillsDirectory(repoRoot, join(pluginDir, "skills"), name),
    ...scanSkillsDirectory(repoRoot, join(pluginDir, ".claude", "skills"), name),
  ];

  // Deduplicate if both exist
  const uniqueSkills: DiscoveredSkill[] = [];
  const seen = new Set<string>();
  for (const s of skills) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    uniqueSkills.push(s);
  }

  const hasClaudeNative =
    existsSync(join(pluginDir, "hooks", "hooks.json")) ||
    existsSync(join(pluginDir, "agents")) ||
    existsSync(join(pluginDir, "commands")) ||
    existsSync(join(pluginDir, ".lsp.json")) ||
    existsSync(join(pluginDir, ".mcp.json")) ||
    existsSync(join(pluginDir, "mcp.json"));

  // Antigravity native discovery strictly loads root hooks.json, mcp_config.json, rules/, and agents/
  // (it ignores commands/ and hooks/hooks.json unless converted by `agy plugin install` staging).
  const hasAntigravityNonSkill =
    existsSync(join(pluginDir, "hooks.json")) ||
    existsSync(join(pluginDir, "mcp_config.json")) ||
    existsSync(join(pluginDir, "rules")) ||
    existsSync(join(pluginDir, "agents"));

  // Codex rich plugins carry hooks, MCP, or executable scripts alongside skills.
  const hasCodexNonSkill =
    existsSync(join(pluginDir, "hooks")) ||
    existsSync(join(pluginDir, ".mcp.json")) ||
    existsSync(join(pluginDir, "mcp.json")) ||
    existsSync(join(pluginDir, "scripts"));

  const hasMcp =
    existsSync(join(pluginDir, "mcp.json")) ||
    existsSync(join(pluginDir, ".mcp.json")) ||
    existsSync(join(pluginDir, "mcp_config.json"));

  return {
    name,
    version,
    description,
    dirPath: pluginDir,
    relPath: relative(repoRoot, pluginDir),
    skills: uniqueSkills,
    hasClaudeNative,
    hasAntigravityNonSkill,
    hasCodexNonSkill,
    hasMcp,
  };
}

function parseProfiles(raw: unknown): Record<string, MarketplaceProfile> {
  if (!isRecord(raw)) return {};
  const out: Record<string, MarketplaceProfile> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    const profile: MarketplaceProfile = {};
    if (typeof value.description === "string") profile.description = value.description;
    if (Array.isArray(value.plugins)) {
      profile.plugins = value.plugins.filter((v): v is string => typeof v === "string");
    }
    if (Array.isArray(value.skills)) {
      profile.skills = value.skills.filter((v): v is string => typeof v === "string");
    }
    if (Array.isArray(value.exclude)) {
      profile.exclude = value.exclude.filter((v): v is string => typeof v === "string");
    }
    if (Array.isArray(value.claudePlugins)) {
      profile.claudePlugins = value.claudePlugins.filter((v): v is string => typeof v === "string");
    }
    if (Array.isArray(value.antigravityPlugins)) {
      profile.antigravityPlugins = value.antigravityPlugins.filter((v): v is string => typeof v === "string");
    }
    if (Array.isArray(value.codexPlugins)) {
      profile.codexPlugins = value.codexPlugins.filter((v): v is string => typeof v === "string");
    }
    out[key] = profile;
  }
  return out;
}

/**
 * Discover all plugins, standalone skills, and optional profiles in any repository.
 * Supports Agent Plugins 1.0 (`catalog/marketplace.json`), Claude (`.claude-plugin/marketplace.json`),
 * Codex (`.agents/plugins/marketplace.json`), and plain skills repos (`skills/`, `.agents/skills/`, root `SKILL.md`).
 */
export function discoverRepo(repoRoot: string): DiscoveredRepo {
  const root = resolve(repoRoot);
  const catalog = readJsonSafe(join(root, "catalog", "marketplace.json"));
  const claudeMkt = readJsonSafe(join(root, ".claude-plugin", "marketplace.json"));
  const codexMkt = readJsonSafe(join(root, ".agents", "plugins", "marketplace.json"));
  const profilesFile = readJsonSafe(join(root, "catalog", "profiles.json"));

  const claudeMarketplaceName =
    (typeof claudeMkt?.name === "string" && claudeMkt.name) ||
    (typeof catalog?.name === "string" && catalog.name) ||
    null;

  const codexMarketplaceName =
    (typeof codexMkt?.name === "string" && codexMkt.name) ||
    (typeof catalog?.name === "string" && catalog.name) ||
    null;

  const marketplaceName =
    (typeof catalog?.name === "string" && catalog.name) ||
    claudeMarketplaceName ||
    codexMarketplaceName ||
    null;

  const profiles: Record<string, MarketplaceProfile> = {
    ...parseProfiles(catalog?.profiles),
    ...parseProfiles(profilesFile?.profiles ?? profilesFile),
  };

  const pluginDirs = new Map<string, string>(); // resolvedDir -> fallbackName

  // 1. Agent Plugins 1.0 catalog
  if (catalog && Array.isArray(catalog.plugins)) {
    for (const entry of catalog.plugins) {
      if (!isRecord(entry) || !isRecord(entry.source)) continue;
      if (entry.source.type === "local" && typeof entry.source.path === "string") {
        const dir = resolve(root, entry.source.path);
        const fallback = typeof entry.name === "string" ? entry.name : basename(dir);
        pluginDirs.set(dir, fallback);
      }
    }
  }

  // 2. Claude marketplace.json
  if (claudeMkt && Array.isArray(claudeMkt.plugins)) {
    const meta = isRecord(claudeMkt.metadata) ? claudeMkt.metadata : null;
    const pluginRoot =
      typeof meta?.pluginRoot === "string" && meta.pluginRoot !== "."
        ? resolve(root, meta.pluginRoot)
        : root;
    for (const entry of claudeMkt.plugins) {
      if (!isRecord(entry)) continue;
      if (typeof entry.source === "string") {
        const dir = resolve(pluginRoot, entry.source);
        const fallback = typeof entry.name === "string" ? entry.name : basename(dir);
        if (!pluginDirs.has(dir)) pluginDirs.set(dir, fallback);
      }
    }
  }

  // 3. Codex marketplace.json
  if (codexMkt && Array.isArray(codexMkt.plugins)) {
    for (const entry of codexMkt.plugins) {
      if (!isRecord(entry) || !isRecord(entry.source)) continue;
      if (entry.source.source === "local" && typeof entry.source.path === "string") {
        const dir = resolve(root, entry.source.path);
        const fallback = typeof entry.name === "string" ? entry.name : basename(dir);
        if (!pluginDirs.has(dir)) pluginDirs.set(dir, fallback);
      }
    }
  }

  const plugins: DiscoveredPlugin[] = [];
  for (const [dir, fallback] of pluginDirs.entries()) {
    const plugin = inspectPlugin(root, dir, fallback);
    if (plugin) plugins.push(plugin);
  }
  plugins.sort((a, b) => a.name.localeCompare(b.name));

  // Standalone skills: catalog.skills + skills/ + .agents/skills/ + root SKILL.md
  const standaloneMap = new Map<string, DiscoveredSkill>();
  const addStandalone = (skill: DiscoveredSkill) => {
    if (!standaloneMap.has(skill.name)) standaloneMap.set(skill.name, skill);
  };

  // Priority order (matches `npx skills` and avoids treating repo-internal `.agents/skills/` as published skills):
  // 1. Explicit `catalog.skills` manifest entries and standard `skills/` directory
  if (catalog && Array.isArray(catalog.skills)) {
    for (const entry of catalog.skills) {
      if (!isRecord(entry) || typeof entry.path !== "string") continue;
      const dirPath = resolve(root, entry.path);
      const skillFile = join(dirPath, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      const { name, description, lineCount } = parseSkillFrontmatter(skillFile);
      addStandalone({
        name,
        description,
        dirPath,
        relPath: relative(root, dirPath),
        plugin: null,
        lineCount,
      });
    }
  }

  for (const s of scanSkillsDirectory(root, join(root, "skills"), null)) {
    addStandalone(s);
  }

  // 2. Root-level single-skill repo (only when no plugins or `skills/` already found)
  if (
    plugins.length === 0 &&
    standaloneMap.size === 0 &&
    existsSync(join(root, "SKILL.md"))
  ) {
    const { name, description, lineCount } = parseSkillFrontmatter(join(root, "SKILL.md"));
    addStandalone({
      name,
      description,
      dirPath: root,
      relPath: ".",
      plugin: null,
      lineCount,
    });
  }

  // 3. Top-level <skill>/SKILL.md (e.g. archify, emilkowalski/skills, openclaw/gogcli)
  if (plugins.length === 0 && standaloneMap.size === 0) {
    for (const s of scanSkillsDirectory(root, root, null)) {
      addStandalone(s);
    }
  }

  // 4. Fallback: `.agents/skills/` ONLY when no published manifest, `skills/`, root `SKILL.md`,
  //    or top-level `<skill>/SKILL.md` exist (otherwise `.agents/skills/` is typically repo-internal dev skills).
  if (plugins.length === 0 && standaloneMap.size === 0) {
    for (const s of scanSkillsDirectory(root, join(root, ".agents", "skills"), null)) {
      addStandalone(s);
    }
  }

  const standaloneSkills = [...standaloneMap.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  return {
    marketplaceName,
    claudeMarketplaceName,
    codexMarketplaceName,
    rootPath: root,
    plugins,
    standaloneSkills,
    profiles,
  };
}
