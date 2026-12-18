import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type RuntimePaths = {
  home: string;
  configDir: string;
  configPath: string;
  lockPath: string;
  dataDir: string;
  reposDir: string;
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

  return {
    home,
    configDir,
    configPath: join(configDir, "config.json"),
    lockPath: join(configDir, "sksync.lock.json"),
    dataDir,
    reposDir: join(dataDir, "repos"),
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
  };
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
