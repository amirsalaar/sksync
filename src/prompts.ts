import * as p from "@clack/prompts";
import pc from "picocolors";
import type { DiscoveredRepo, HarnessName, SourceSpec } from "./types";

const ASCII_BANNER = [
  "     _                           ",
  " ___| | _____ _   _ _ __   ___   ",
  "/ __| |/ / __| | | | '_ \\ / __|  ",
  "\\__ \\   <\\__ \\ |_| | | | | (__   ",
  "|___/_|\\_\\___/\\__, |_| |_|\\___|  ",
  "              |___/              ",
].join("\n");

export function printBanner(): void {
  console.log(pc.cyan(ASCII_BANNER));
}

export function isInteractiveSession(options: {
  flags: ReadonlySet<string>;
  jsonOut: boolean;
  isStdinTTY?: boolean;
  isStdoutTTY?: boolean;
}): boolean {
  const stdinTTY = options.isStdinTTY ?? Boolean(process.stdin.isTTY);
  const stdoutTTY = options.isStdoutTTY ?? Boolean(process.stdout.isTTY);
  return stdinTTY && stdoutTTY && !options.jsonOut;
}

export function shouldPromptAdd(options: {
  spec: SourceSpec;
  flags: ReadonlySet<string>;
  jsonOut: boolean;
  dryRun: boolean;
  isStdinTTY?: boolean;
  isStdoutTTY?: boolean;
}): boolean {
  if (options.dryRun) return false;
  if (options.flags.has("--all")) return false;
  if (!isInteractiveSession(options)) return false;
  const hasExplicitFilter =
    (options.spec.profiles?.length ?? 0) > 0 ||
    (options.spec.plugins?.length ?? 0) > 0 ||
    (options.spec.skills?.length ?? 0) > 0;
  return !hasExplicitFilter;
}

export type NativePluginAvailability = {
  claude: boolean;
  antigravity: boolean;
  codex: boolean;
};

export function detectNativePluginPrompts(
  discovered: DiscoveredRepo,
  harnesses: readonly HarnessName[],
  spec: SourceSpec,
): NativePluginAvailability {
  const selectedPluginNames = new Set(spec.plugins ?? []);
  for (const profName of spec.profiles ?? []) {
    for (const pName of discovered.profiles[profName]?.plugins ?? []) {
      selectedPluginNames.add(pName);
    }
  }
  const hasFilter =
    (spec.profiles?.length ?? 0) > 0 ||
    (spec.plugins?.length ?? 0) > 0 ||
    (spec.skills?.length ?? 0) > 0;
  const candidates = hasFilter
    ? discovered.plugins.filter((pl) => selectedPluginNames.has(pl.name))
    : discovered.plugins;

  return {
    claude:
      harnesses.includes("claude-code") &&
      spec.claudePlugins === undefined &&
      spec.nativePlugins?.claude === undefined &&
      candidates.some((pl) => pl.hasClaudeNative),
    antigravity:
      harnesses.includes("antigravity") &&
      spec.nativePlugins?.antigravity === undefined &&
      candidates.some((pl) => pl.hasAntigravityNonSkill),
    codex:
      harnesses.includes("codex") &&
      spec.nativePlugins?.codex === undefined &&
      candidates.some((pl) => pl.hasCodexNonSkill),
  };
}

export type SelectableItem = {
  value: string;
  label: string;
  hint?: string;
  kind: "plugin" | "skill";
  name: string;
};

export function buildSelectableItems(discovered: DiscoveredRepo): SelectableItem[] {
  const items: SelectableItem[] = [];
  for (const pl of discovered.plugins) {
    const badges: string[] = [];
    if (pl.hasClaudeNative) badges.push("claude");
    if (pl.hasAntigravityNonSkill) badges.push("antigravity");
    if (pl.hasCodexNonSkill) badges.push("codex");
    const skillCount = pl.skills.length;
    const hintParts = [`${skillCount} skill${skillCount === 1 ? "" : "s"}`];
    if (badges.length > 0) hintParts.push(`native: ${badges.join("/")}`);
    items.push({
      value: `plugin:${pl.name}`,
      label: `${pl.name} ${pc.dim("[plugin]")}`,
      hint: hintParts.join(" · "),
      kind: "plugin",
      name: pl.name,
    });
  }
  for (const sk of discovered.standaloneSkills) {
    items.push({
      value: `skill:${sk.name}`,
      label: `${sk.name} ${pc.dim("[skill]")}`,
      hint: sk.description ? sk.description.slice(0, 60) : undefined,
      kind: "skill",
      name: sk.name,
    });
  }
  return items;
}

export function shouldPromptHarnesses(options: {
  explicitHarnesses: readonly string[];
  flags: ReadonlySet<string>;
  jsonOut: boolean;
  dryRun: boolean;
  isStdinTTY?: boolean;
  isStdoutTTY?: boolean;
}): boolean {
  if (options.dryRun) return false;
  if (options.explicitHarnesses.length > 0) return false;
  return isInteractiveSession(options);
}

const HARNESS_HINTS: Record<HarnessName, string> = {
  codex: "reads .agents/skills natively",
  "claude-code": "symlinks + native Claude plugins",
  pi: "reads .agents/skills natively",
  hermes: "uses skills.external_dirs (global only)",
  cursor: "symlinks .cursor/skills",
  opencode: "native in projects; symlinks ~/.config/opencode/skills globally",
  antigravity: "skills.json + native plugins.json",
  "github-copilot": "reads .agents/skills natively",
};

/**
 * Interactive multi-select to confirm which harnesses the user actually uses.
 * Pre-selects auto-detected harnesses. Returns null if cancelled.
 */
export async function promptHarnesses(options: {
  detected: readonly HarnessName[];
  allHarnesses: readonly HarnessName[];
  scope: "global" | "project";
}): Promise<HarnessName[] | null> {
  const { detected, allHarnesses, scope } = options;
  const detectedSet = new Set(detected);

  printBanner();
  p.intro(pc.bold(`Configure ${scope} harnesses`));

  const picked = await p.multiselect<HarnessName>({
    message: "Which coding harnesses do you use? (space to toggle, enter to confirm)",
    options: allHarnesses.map((h) => ({
      value: h,
      label: detectedSet.has(h) ? `${h} ${pc.dim("(detected)")}` : h,
      hint: HARNESS_HINTS[h],
    })),
    initialValues: detected.length > 0 ? [...detected] : ["codex", "claude-code"],
    required: true,
  });

  if (p.isCancel(picked)) {
    p.cancel("Cancelled.");
    return null;
  }
  return picked;
}

export function buildAddModeOptions(
  discovered: DiscoveredRepo,
  totalSkills: number,
  itemCount: number,
): Array<{ value: string; label: string; hint?: string }> {
  const profileNames = Object.keys(discovered.profiles);
  const modeOptions: Array<{ value: string; label: string; hint?: string }> = [];
  if (profileNames.length > 0) {
    modeOptions.push({
      value: "profiles",
      label: "Choose profile(s)",
      hint: profileNames.join(", "),
    });
  }
  modeOptions.push({
    value: "all",
    label: `All skills (${totalSkills})`,
    hint: "symlink into .agents/skills",
  });
  if (itemCount > 1) {
    modeOptions.push({
      value: "pick",
      label: "Pick specific plugins / skills",
      hint: "interactive checklist",
    });
  }
  return modeOptions;
}

export function defaultProfileInitialValues(profileNames: readonly string[]): string[] | undefined {
  return profileNames.includes("default") ? ["default"] : undefined;
}

/**
 * Interactive picker for `sksync add`. Returns updated SourceSpec, or null if user cancelled.
 */
export async function promptAddSelection(options: {
  discovered: DiscoveredRepo;
  harnesses: readonly HarnessName[];
  spec: SourceSpec;
  showBanner?: boolean;
}): Promise<SourceSpec | null> {
  const { discovered, harnesses, showBanner = true } = options;
  const nextSpec: SourceSpec = { ...options.spec };

  const profileNames = Object.keys(discovered.profiles);
  const items = buildSelectableItems(discovered);
  const totalSkills =
    discovered.standaloneSkills.length +
    discovered.plugins.reduce((sum, pl) => sum + pl.skills.length, 0);

  if (totalSkills === 0 && discovered.plugins.length === 0) {
    return nextSpec;
  }

  if (showBanner) printBanner();
  p.intro(
    pc.bold(`Add ${nextSpec.repo}`) +
      pc.dim(
        ` (${discovered.plugins.length} plugin(s), ${discovered.standaloneSkills.length} standalone skill(s)${profileNames.length > 0 ? `, ${profileNames.length} profile(s)` : ""})`,
      ),
  );

  // Skip the pointless 1-option menu for single-skill repos with no profiles
  if (profileNames.length === 0 && items.length <= 1) {
    p.log.info(`Selected all skills (${totalSkills}).`);
  } else {
    const modeOptions = buildAddModeOptions(discovered, totalSkills, items.length);

    const mode = await p.select({
      message: "What do you want to install?",
      options: modeOptions,
    });
    if (p.isCancel(mode)) {
      p.cancel("Cancelled.");
      return null;
    }

    if (mode === "profiles") {
      const pickedProfiles = await p.multiselect({
        message: "Select profile(s) to enable",
        options: profileNames.map((name) => {
          const prof = discovered.profiles[name];
          const parts: string[] = [];
          if (prof?.plugins?.length) parts.push(`${prof.plugins.length} plugin(s)`);
          if (prof?.skills?.length) parts.push(`${prof.skills.length} skill(s)`);
          return {
            value: name,
            label: name,
            hint: prof?.description ?? (parts.length > 0 ? parts.join(", ") : undefined),
          };
        }),
        initialValues: defaultProfileInitialValues(profileNames),
        required: true,
      });
      if (p.isCancel(pickedProfiles)) {
        p.cancel("Cancelled.");
        return null;
      }
      nextSpec.profiles = pickedProfiles;
    } else if (mode === "pick") {
      const picked = await p.multiselect({
        message: "Select plugins and/or skills (space to toggle, enter to confirm)",
        options: items.map((item) => ({
          value: item.value,
          label: item.label,
          hint: item.hint,
        })),
        required: true,
      });
      if (p.isCancel(picked)) {
        p.cancel("Cancelled.");
        return null;
      }
      const pickedPlugins: string[] = [];
      const pickedSkills: string[] = [];
      for (const val of picked) {
        if (val.startsWith("plugin:")) pickedPlugins.push(val.slice("plugin:".length));
        if (val.startsWith("skill:")) pickedSkills.push(val.slice("skill:".length));
      }
      if (pickedPlugins.length > 0) nextSpec.plugins = pickedPlugins;
      if (pickedSkills.length > 0) nextSpec.skills = pickedSkills;
    }
  }

  // Ask about non-skill native plugins only when the repo actually carries them for active harnesses
  const nativeAvail = detectNativePluginPrompts(discovered, harnesses, nextSpec);
  if (nativeAvail.claude) {
    const enableClaude = await p.confirm({
      message: "Also install Claude native plugins (hooks, agents, commands, MCPs)?",
      initialValue: true,
    });
    if (p.isCancel(enableClaude)) {
      p.cancel("Cancelled.");
      return null;
    }
    if (enableClaude) nextSpec.claudePlugins = true;
  }
  if (nativeAvail.antigravity) {
    const enableAgy = await p.confirm({
      message: "Also register Antigravity native plugins (auto-excludes overlapping skills)?",
      initialValue: true,
    });
    if (p.isCancel(enableAgy)) {
      p.cancel("Cancelled.");
      return null;
    }
    if (enableAgy) {
      nextSpec.nativePlugins = { ...(nextSpec.nativePlugins ?? {}), antigravity: true };
    }
  }
  if (nativeAvail.codex) {
    const enableCodex = await p.confirm({
      message: "Also install Codex native plugins (note: Codex has no skills.json exclude filter)?",
      initialValue: false,
    });
    if (p.isCancel(enableCodex)) {
      p.cancel("Cancelled.");
      return null;
    }
    if (enableCodex) {
      nextSpec.nativePlugins = { ...(nextSpec.nativePlugins ?? {}), codex: true };
    }
  }

  p.outro(pc.green("Selection saved — syncing now."));
  return nextSpec;
}
