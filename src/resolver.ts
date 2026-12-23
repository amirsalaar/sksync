import { deriveAlias } from "./paths";
import type {
  ConflictNotice,
  DiscoveredRepo,
  DiscoveredSkill,
  ResolutionResult,
  ResolvedAntigravityPlugin,
  ResolvedClaudePlugin,
  ResolvedCodexPlugin,
  ResolvedSkill,
  SksyncConfig,
  SourceSpec,
} from "./types";

export type DiscoveredSourceEntry = {
  spec: SourceSpec;
  alias: string;
  discovered: DiscoveredRepo;
};

function matchesPattern(name: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (!pattern.includes("*")) return name === pattern;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(name);
}

function matchesAny(name: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesPattern(name, pattern));
}

export function isSourceActiveForTags(
  spec: SourceSpec,
  activeTags: readonly string[],
): boolean {
  if (!spec.whenTags || spec.whenTags.length === 0) return true;
  if (activeTags.length === 0) return false;
  return spec.whenTags.some((tag) => activeTags.includes(tag));
}

/**
 * Resolve ordered sources + active machine tags into a deduplicated set of
 * canonical skills and optional native Claude plugins.
 */
export function resolveSources(
  config: SksyncConfig,
  entries: readonly DiscoveredSourceEntry[],
): ResolutionResult {
  const globalExcludes = config.exclude ?? [];
  const activeTags = config.tags ?? [];

  const chosenSkills = new Map<string, ResolvedSkill>();
  const claudePlugins: ResolvedClaudePlugin[] = [];
  const antigravityPlugins: ResolvedAntigravityPlugin[] = [];
  const codexPlugins: ResolvedCodexPlugin[] = [];
  const conflicts: ConflictNotice[] = [];
  const warnings: string[] = [];

  for (const entry of entries) {
    const { spec, alias, discovered } = entry;
    if (!isSourceActiveForTags(spec, activeTags)) {
      continue;
    }

    const pluginFilter = new Set<string>(spec.plugins ?? []);
    const skillFilter = [...(spec.skills ?? [])];
    const sourceExcludes = [...(spec.exclude ?? [])];
    const claudePluginSelection = new Set<string>();
    const antigravityPluginSelection = new Set<string>();
    const codexPluginSelection = new Set<string>();

    // Expand requested marketplace profiles
    const requestedProfiles = spec.profiles ?? [];
    for (const profName of requestedProfiles) {
      const profile = discovered.profiles[profName];
      if (!profile) {
        warnings.push(
          `Source "${alias}" does not define profile "${profName}". Available: ${Object.keys(discovered.profiles).join(", ") || "none"}`,
        );
        continue;
      }
      for (const p of profile.plugins ?? []) pluginFilter.add(p);
      for (const s of profile.skills ?? []) skillFilter.push(s);
      for (const ex of profile.exclude ?? []) sourceExcludes.push(ex);
      for (const cp of profile.claudePlugins ?? []) claudePluginSelection.add(cp);
      for (const ap of profile.antigravityPlugins ?? []) antigravityPluginSelection.add(ap);
      for (const xp of profile.codexPlugins ?? []) codexPluginSelection.add(xp);
    }

    const hasExplicitFilter =
      requestedProfiles.length > 0 ||
      (spec.plugins && spec.plugins.length > 0) ||
      (spec.skills && spec.skills.length > 0);

    // Collect candidate skills from this source
    const candidates: DiscoveredSkill[] = [];
    const selectedPlugins = new Set<string>();

    if (!hasExplicitFilter) {
      for (const plugin of discovered.plugins) {
        selectedPlugins.add(plugin.name);
        candidates.push(...plugin.skills);
      }
      candidates.push(...discovered.standaloneSkills);
    } else {
      for (const plugin of discovered.plugins) {
        if (pluginFilter.has(plugin.name)) {
          selectedPlugins.add(plugin.name);
          candidates.push(...plugin.skills);
        } else if (skillFilter.length > 0) {
          for (const skill of plugin.skills) {
            if (matchesAny(skill.name, skillFilter)) {
              candidates.push(skill);
            }
          }
        }
      }
      for (const pName of pluginFilter) {
        if (!discovered.plugins.some((p) => p.name === pName)) {
          warnings.push(`Source "${alias}": requested plugin "${pName}" not found.`);
        }
      }
      for (const skill of discovered.standaloneSkills) {
        if (skillFilter.length > 0 && matchesAny(skill.name, skillFilter)) {
          candidates.push(skill);
        }
      }
    }

    // Filter exclusions & resolve conflicts deterministically (earlier source wins)
    for (const candidate of candidates) {
      if (matchesAny(candidate.name, globalExcludes) || matchesAny(candidate.name, sourceExcludes)) {
        continue;
      }
      const existing = chosenSkills.get(candidate.name);
      if (existing) {
        if (existing.sourceAlias !== alias) {
          conflicts.push({
            skillName: candidate.name,
            winnerSource: existing.sourceAlias,
            skippedSource: alias,
          });
        }
        continue;
      }
      chosenSkills.set(candidate.name, {
        name: candidate.name,
        description: candidate.description,
        sourceAlias: alias,
        sourceRepo: spec.repo,
        plugin: candidate.plugin,
        targetDir: candidate.dirPath,
        lineCount: candidate.lineCount,
      });
    }

    // Resolve Claude native plugins (backwards-compatible with claudePlugins and nativePlugins.claude)
    const claudeMpName = discovered.claudeMarketplaceName ?? discovered.marketplaceName;
    const claudeOptIn = spec.nativePlugins?.claude ?? spec.claudePlugins;
    if (!claudeMpName && claudeOptIn) {
      warnings.push(
        `Source "${alias}": Claude native plugins requested, but repo has no Claude/Agent Plugins marketplace manifest.`,
      );
    }
    if (claudeMpName) {
      if (claudeOptIn === true) {
        for (const plugin of discovered.plugins) {
          if (selectedPlugins.has(plugin.name) && plugin.hasClaudeNative) {
            claudePluginSelection.add(plugin.name);
          }
        }
      } else if (Array.isArray(claudeOptIn)) {
        for (const name of claudeOptIn) claudePluginSelection.add(name);
      }

      for (const pluginName of claudePluginSelection) {
        const plugin = discovered.plugins.find((p) => p.name === pluginName);
        if (!plugin) {
          warnings.push(`Source "${alias}": claudePlugin "${pluginName}" not found.`);
          continue;
        }
        claudePlugins.push({
          marketplaceName: claudeMpName,
          marketplaceSource: spec.repo,
          pluginName: plugin.name,
          skillNames: plugin.skills.map((s) => s.name),
        });
      }
    }

    // Resolve Antigravity native plugins (only non-skill plugins when set to true, avoiding duplicate skills)
    const agyOptIn = spec.nativePlugins?.antigravity;
    if (agyOptIn === true) {
      for (const plugin of discovered.plugins) {
        if (selectedPlugins.has(plugin.name) && plugin.hasAntigravityNonSkill) {
          antigravityPluginSelection.add(plugin.name);
        }
      }
    } else if (Array.isArray(agyOptIn)) {
      for (const name of agyOptIn) antigravityPluginSelection.add(name);
    }
    for (const pluginName of antigravityPluginSelection) {
      const plugin = discovered.plugins.find((p) => p.name === pluginName);
      if (!plugin) {
        warnings.push(`Source "${alias}": antigravityPlugin "${pluginName}" not found.`);
        continue;
      }
      if (!plugin.hasAntigravityNonSkill) {
        warnings.push(
          `Source "${alias}": plugin "${pluginName}" has no Antigravity non-skill components (root hooks.json, mcp_config.json, rules/, agents/); skipping native registration.`,
        );
        continue;
      }
      antigravityPlugins.push({
        marketplaceName: discovered.marketplaceName,
        pluginName: plugin.name,
        dirPath: plugin.dirPath,
        skillNames: plugin.skills.map((s) => s.name),
      });
    }

    // Resolve Codex native plugins (only non-skill plugins when set to true)
    const codexMpName = discovered.codexMarketplaceName ?? discovered.marketplaceName;
    const codexOptIn = spec.nativePlugins?.codex;
    if (!codexMpName && codexOptIn) {
      warnings.push(
        `Source "${alias}": Codex native plugins requested, but repo has no Codex/Agent Plugins marketplace manifest.`,
      );
    }
    if (codexMpName) {
      if (codexOptIn === true) {
        for (const plugin of discovered.plugins) {
          if (selectedPlugins.has(plugin.name) && plugin.hasCodexNonSkill) {
            codexPluginSelection.add(plugin.name);
          }
        }
      } else if (Array.isArray(codexOptIn)) {
        for (const name of codexOptIn) codexPluginSelection.add(name);
      }
      for (const pluginName of codexPluginSelection) {
        const plugin = discovered.plugins.find((p) => p.name === pluginName);
        if (!plugin) {
          warnings.push(`Source "${alias}": codexPlugin "${pluginName}" not found.`);
          continue;
        }
        if (!plugin.hasCodexNonSkill && codexOptIn !== undefined) {
          warnings.push(
            `Source "${alias}": plugin "${pluginName}" is skill-only for Codex; ~/.agents/skills already serves it without installing the Codex plugin.`,
          );
          continue;
        }
        codexPlugins.push({
          marketplaceName: codexMpName,
          marketplaceSource: spec.repo,
          pluginName: plugin.name,
          skillNames: plugin.skills.map((s) => s.name),
          hasNonSkill: plugin.hasCodexNonSkill,
        });
      }
    }
  }

  return {
    skills: [...chosenSkills.values()].sort((a, b) => a.name.localeCompare(b.name)),
    claudePlugins,
    antigravityPlugins,
    codexPlugins,
    conflicts,
    warnings,
  };
}

export function sourceAliasFor(spec: SourceSpec): string {
  return spec.alias ?? deriveAlias(spec.repo);
}
