import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type RuntimePaths = {
  home: string;
  configDir: string;
  configPath: string;
  lockPath: string;
  dataDir: string;
  reposDir: string;
  checkoutsDir: string;
  statePath: string;
  backupsDir: string;
  canonicalSkillsDir: string;
  claudeDir: string;
  claudeSkillsDir: string;
  codexDir: string;
  hermesDir: string;
  piAgentDir: string;
  cursorSkillsDir: string;
  opencodeSkillsDir: string;
  antigravityDir: string;
  antigravityConfigDir: string;
  copilotDir: string;
  copilotSkillsDir: string;
};

export type ProjectPaths = {
  projectRoot: string;
  configPath: string;
  lockPath: string;
  statePath: string;
  gitignorePath: string;
  canonicalSkillsDir: string;
  claudeDir: string;
  claudeSkillsDir: string;
  cursorSkillsDir: string;
};

export function resolvePaths(env: NodeJS.ProcessEnv = process.env): RuntimePaths {
  const home = resolve(env.HOME?.trim() || homedir());
  const configRoot = env.XDG_CONFIG_HOME?.trim()
    ? resolve(env.XDG_CONFIG_HOME)
    : join(home, ".config");
  const dataRoot = env.XDG_DATA_HOME?.trim()
    ? resolve(env.XDG_DATA_HOME)
    : join(home, ".local", "share");

  const configDir = env.SKSYNC_CONFIG_DIR?.trim()
    ? resolve(env.SKSYNC_CONFIG_DIR)
    : join(configRoot, "sksync");
  const dataDir = env.SKSYNC_DATA_DIR?.trim()
    ? resolve(env.SKSYNC_DATA_DIR)
    : join(dataRoot, "sksync");

  const claudeDir = env.CLAUDE_CONFIG_DIR?.trim()
    ? resolve(env.CLAUDE_CONFIG_DIR)
    : join(home, ".claude");
  const codexDir = env.CODEX_HOME?.trim()
    ? resolve(env.CODEX_HOME)
    : join(home, ".codex");
  const hermesDir = env.HERMES_HOME?.trim()
    ? resolve(env.HERMES_HOME)
    : join(home, ".hermes");
  const piAgentDir = env.PI_CODING_AGENT_DIR?.trim()
    ? resolve(env.PI_CODING_AGENT_DIR)
    : join(home, ".pi", "agent");
  const copilotDir = env.COPILOT_HOME?.trim()
    ? resolve(env.COPILOT_HOME)
    : join(home, ".copilot");

  return {
    home,
    configDir,
    configPath: join(configDir, "config.json"),
    lockPath: join(configDir, "sksync.lock.json"),
    dataDir,
    reposDir: join(dataDir, "repos"),
    checkoutsDir: join(dataDir, "checkouts"),
    statePath: join(dataDir, "state.json"),
    backupsDir: join(dataDir, "backups"),
    canonicalSkillsDir: join(home, ".agents", "skills"),
    claudeDir,
    claudeSkillsDir: join(claudeDir, "skills"),
    codexDir,
    hermesDir,
    piAgentDir,
    cursorSkillsDir: join(home, ".cursor", "skills"),
    opencodeSkillsDir: join(configRoot, "opencode", "skills"),
    antigravityDir: join(home, ".gemini", "antigravity"),
    antigravityConfigDir: join(home, ".gemini", "config"),
    copilotDir,
    copilotSkillsDir: join(copilotDir, "skills"),
  };
}

/**
 * Resolve the enclosing Git repository root using `git rev-parse --show-toplevel`.
 * Returns null if outside a Git repo or if the repo root is the user's HOME directory.
 */
export function findGitRoot(startDir: string, homeDir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: startDir,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!out) return null;
    const root = resolve(out);
    if (root === resolve(homeDir)) return null;
    return root;
  } catch {
    return null;
  }
}

export function resolveProjectPaths(projectRoot: string): ProjectPaths {
  const root = resolve(projectRoot);
  return {
    projectRoot: root,
    configPath: join(root, ".sksync.json"),
    lockPath: join(root, ".sksync.lock.json"),
    statePath: join(root, ".sksync.state.json"),
    gitignorePath: join(root, ".gitignore"),
    canonicalSkillsDir: join(root, ".agents", "skills"),
    claudeDir: join(root, ".claude"),
    claudeSkillsDir: join(root, ".claude", "skills"),
    cursorSkillsDir: join(root, ".cursor", "skills"),
  };
}

export function findProjectManifest(startDir: string, homeDir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const gitRoot = findGitRoot(startDir, homeDir, env);
  if (gitRoot && existsSync(join(gitRoot, ".sksync.json"))) {
    return gitRoot;
  }
  return null;
}

export function deriveAlias(repo: string): string {
  const cleaned = repo
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  const parts = cleaned.split(/[/:]/).filter(Boolean);
  const tail = parts[parts.length - 1] ?? "source";
  return tail.replace(/[^a-zA-Z0-9._-]/g, "-").toLowerCase();
}
