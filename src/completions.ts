import { ALL_HARNESSES } from "./types";

export type CompletionShell = "zsh" | "bash" | "fish";

export const COMPLETION_SHELLS: readonly CompletionShell[] = ["zsh", "bash", "fish"] as const;

type CommandSpec = {
  name: string;
  desc: string;
  flags: readonly string[];
};

const SCOPE_FLAGS = ["-g", "--global", "-p", "--project"] as const;

const COMMAND_SPECS: readonly CommandSpec[] = [
  {
    name: "init",
    desc: "Create global config.json or project .sksync.json",
    flags: [...SCOPE_FLAGS, "--harnesses", "--force", "--dry-run", "--json", "-h", "--help"],
  },
  {
    name: "add",
    desc: "Add a remote repo or local path and sync",
    flags: [
      ...SCOPE_FLAGS,
      "--alias",
      "--ref",
      "--sparse",
      "--profile",
      "--plugin",
      "--skill",
      "--exclude",
      "--all",
      "--claude-plugins",
      "--antigravity-plugins",
      "--codex-plugins",
      "--when-tag",
      "--frozen-lockfile",
      "--offline",
      "--dry-run",
      "--no-sync",
      "--json",
      "-h",
      "--help",
    ],
  },
  {
    name: "remove",
    desc: "Remove a source from config and prune symlinks",
    flags: [...SCOPE_FLAGS, "--dry-run", "--no-sync", "--json", "-h", "--help"],
  },
  {
    name: "sync",
    desc: "Clone/resolve sources and symlink skills to harnesses",
    flags: [...SCOPE_FLAGS, "--tag", "--frozen-lockfile", "--offline", "--dry-run", "--json", "-h", "--help"],
  },
  {
    name: "update",
    desc: "Pull latest commits, update lockfile, and sync",
    flags: [...SCOPE_FLAGS, "--tag", "--frozen-lockfile", "--offline", "--dry-run", "--json", "-h", "--help"],
  },
  {
    name: "list",
    desc: "Show configured sources, skills, and symlinks",
    flags: [...SCOPE_FLAGS, "--json", "-h", "--help"],
  },
  {
    name: "doctor",
    desc: "Audit duplicates, broken links, caches, and budget",
    flags: [...SCOPE_FLAGS, "--strict", "--json", "-h", "--help"],
  },
  {
    name: "validate",
    desc: "Validate a marketplace or skills repository",
    flags: ["--strict", "--json", "-h", "--help"],
  },
  {
    name: "prune",
    desc: "Remove orphaned repos and stale checkouts",
    flags: ["--dry-run", "--json", "-h", "--help"],
  },
  {
    name: "gc",
    desc: "Alias for prune",
    flags: ["--dry-run", "--json", "-h", "--help"],
  },
  {
    name: "self-update",
    desc: "Update global sksync to the latest release",
    flags: ["--ref", "--dry-run", "--json", "-h", "--help"],
  },
  {
    name: "completion",
    desc: "Generate shell completion script (zsh, bash, fish)",
    flags: ["-h", "--help"],
  },
];

export function isCompletionShell(value: string): value is CompletionShell {
  return value === "zsh" || value === "bash" || value === "fish";
}

function renderZsh(): string {
  const harnesses = ALL_HARNESSES.join(" ");
  const cmdLines = COMMAND_SPECS.map((c) => `    '${c.name}:${c.desc.replace(/'/g, "'\\''")}'`).join("\n");
  const flagCases = COMMAND_SPECS.map(
    (c) => `        ${c.name}) compadd -- ${c.flags.join(" ")} ;;`,
  ).join("\n");

  return `#compdef sksync
# Add to ~/.zshrc: eval "$(sksync completion zsh)"

_sksync() {
  local -a commands
  local cmd="" prev="" scope_flag=""
  local i

  for (( i = 2; i < CURRENT; i++ )); do
    case "\${words[i]}" in
      -p|--project) scope_flag="-p" ;;
      -g|--global) scope_flag="-g" ;;
      -*) ;;
      *)
        if [[ -z "$cmd" ]]; then
          cmd="\${words[i]}"
        fi
        ;;
    esac
  done

  if (( CURRENT > 2 )); then
    prev="\${words[CURRENT-1]}"
  fi

  if [[ "$prev" == "--harnesses" ]]; then
    _values -s , 'harnesses' ${harnesses}
    return 0
  fi

  if [[ -z "$cmd" && "\${words[CURRENT]}" != -* ]]; then
    commands=(
${cmdLines}
    )
    _describe 'command' commands
    return 0
  fi

  if [[ "\${words[CURRENT]}" == -* ]]; then
    if [[ -z "$cmd" ]]; then
      compadd -- -g --global -p --project -h --help -v --version
      return 0
    fi
    case "$cmd" in
${flagCases}
    esac
    return 0
  fi

  case "$cmd" in
    completion)
      compadd -- zsh bash fish
      ;;
    update|remove)
      local -a aliases
      aliases=("\${(@f)$(sksync __complete aliases $scope_flag 2>/dev/null)}")
      if (( \${#aliases[@]} > 0 )) && [[ -n "\${aliases[1]}" ]]; then
        compadd -- $aliases
      fi
      ;;
    validate)
      _files -/
      ;;
    add)
      _files
      ;;
  esac
}

if [[ -n "$ZSH_VERSION" ]]; then
  compdef _sksync sksync
fi
`;
}

function renderBash(): string {
  const harnesses = ALL_HARNESSES.join(" ");
  const commands = COMMAND_SPECS.map((c) => c.name).join(" ");
  const flagCases = COMMAND_SPECS.map(
    (c) => `      ${c.name}) opts="${c.flags.join(" ")}" ;;`,
  ).join("\n");

  return `# Add to ~/.bashrc: eval "$(sksync completion bash)"

_sksync_completions() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local prev=""
  local cmd=""
  local scope_flag=""
  local i

  if (( COMP_CWORD > 0 )); then
    prev="\${COMP_WORDS[COMP_CWORD-1]}"
  fi

  for (( i = 1; i < COMP_CWORD; i++ )); do
    case "\${COMP_WORDS[i]}" in
      -p|--project) scope_flag="-p" ;;
      -g|--global) scope_flag="-g" ;;
      -*) ;;
      *)
        if [[ -z "$cmd" ]]; then
          cmd="\${COMP_WORDS[i]}"
        fi
        ;;
    esac
  done

  if [[ "$prev" == "--harnesses" ]]; then
    local prefix=""
    if [[ "$cur" == *,* ]]; then
      prefix="\${cur%,*},"
    fi
    local part="\${cur##*,}"
    COMPREPLY=( $(compgen -P "$prefix" -W "${harnesses}" -- "$part") )
    return 0
  fi

  if [[ -z "$cmd" ]]; then
    if [[ "$cur" == -* ]]; then
      COMPREPLY=( $(compgen -W "-g --global -p --project -h --help -v --version" -- "$cur") )
    else
      COMPREPLY=( $(compgen -W "${commands}" -- "$cur") )
    fi
    return 0
  fi

  if [[ "$cur" == -* ]]; then
    local opts=""
    case "$cmd" in
${flagCases}
    esac
    COMPREPLY=( $(compgen -W "$opts" -- "$cur") )
    return 0
  fi

  case "$cmd" in
    completion)
      COMPREPLY=( $(compgen -W "zsh bash fish" -- "$cur") )
      ;;
    update|remove)
      local aliases
      aliases="$(sksync __complete aliases $scope_flag 2>/dev/null)"
      COMPREPLY=( $(compgen -W "$aliases" -- "$cur") )
      ;;
    validate)
      COMPREPLY=( $(compgen -d -- "$cur") )
      ;;
    add)
      COMPREPLY=( $(compgen -f -- "$cur") )
      ;;
  esac
}

complete -F _sksync_completions sksync
`;
}

function renderFish(): string {
  const harnesses = ALL_HARNESSES.join(" ");
  const lines: string[] = [
    "# Add to ~/.config/fish/config.fish: sksync completion fish | source",
    "complete -c sksync -f",
    "",
    "# Global flags before subcommand",
    'complete -c sksync -n "__fish_use_subcommand" -s g -l global -d "Target global scope"',
    'complete -c sksync -n "__fish_use_subcommand" -s p -l project -d "Target project scope"',
    'complete -c sksync -n "__fish_use_subcommand" -s h -l help -d "Show help"',
    'complete -c sksync -n "__fish_use_subcommand" -s v -l version -d "Show version"',
    "",
    "# Commands",
  ];

  for (const c of COMMAND_SPECS) {
    lines.push(
      `complete -c sksync -n "__fish_use_subcommand" -a "${c.name}" -d "${c.desc.replace(/"/g, '\\"')}"`,
    );
  }

  lines.push("", "# Per-command flags");
  for (const c of COMMAND_SPECS) {
    for (const f of c.flags) {
      if (f.startsWith("--")) {
        const longName = f.slice(2);
        if (longName === "harnesses") {
          lines.push(
            `complete -c sksync -n "__fish_seen_subcommand_from ${c.name}" -l ${longName} -r -a "${harnesses}"`,
          );
        } else {
          lines.push(
            `complete -c sksync -n "__fish_seen_subcommand_from ${c.name}" -l ${longName}`,
          );
        }
      } else if (f.startsWith("-") && f.length === 2) {
        lines.push(`complete -c sksync -n "__fish_seen_subcommand_from ${c.name}" -s ${f.slice(1)}`);
      }
    }
  }

  lines.push(
    "",
    "# Dynamic and positional completions",
    'complete -c sksync -n "__fish_seen_subcommand_from completion" -a "zsh bash fish"',
    'complete -c sksync -n "__fish_seen_subcommand_from update remove" -a "(sksync __complete aliases 2>/dev/null)"',
    'complete -c sksync -n "__fish_seen_subcommand_from validate" -a "(__fish_complete_directories)"',
    'complete -c sksync -n "__fish_seen_subcommand_from add" -F',
    "",
  );

  return lines.join("\n");
}

export function renderCompletion(shell: CompletionShell): string {
  switch (shell) {
    case "zsh":
      return renderZsh();
    case "bash":
      return renderBash();
    case "fish":
      return renderFish();
  }
}
