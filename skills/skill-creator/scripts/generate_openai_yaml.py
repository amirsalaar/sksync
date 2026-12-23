#!/usr/bin/env python3
"""
OpenAI YAML Generator - Creates agents/openai.yaml for a skill directory.

Works with stdlib only (no PyYAML required) and refuses to clobber an existing
agents/openai.yaml containing `policy:` or `dependencies:` unless --force is set.

Usage:
    python3 generate_openai_yaml.py <skill_dir> [--name <skill_name>] [--interface key=value] [--force]
"""

import argparse
import re
import sys
from pathlib import Path

ACRONYMS = {"GH", "MCP", "API", "CI", "CLI", "LLM", "PDF", "PR", "UI", "URL", "SQL"}

BRANDS = {
    "openai": "OpenAI",
    "openapi": "OpenAPI",
    "github": "GitHub",
    "pagerduty": "PagerDuty",
    "datadog": "DataDog",
    "sqlite": "SQLite",
    "fastapi": "FastAPI",
}

SMALL_WORDS = {"and", "or", "to", "up", "with"}

ALLOWED_INTERFACE_KEYS = {
    "display_name",
    "short_description",
    "icon_small",
    "icon_large",
    "brand_color",
    "default_prompt",
}


def yaml_quote(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
    return f'"{escaped}"'


def format_display_name(skill_name: str) -> str:
    words = [word for word in skill_name.split("-") if word]
    formatted = []
    for index, word in enumerate(words):
        lower = word.lower()
        upper = word.upper()
        if upper in ACRONYMS:
            formatted.append(upper)
            continue
        if lower in BRANDS:
            formatted.append(BRANDS[lower])
            continue
        if index > 0 and lower in SMALL_WORDS:
            formatted.append(lower)
            continue
        formatted.append(word.capitalize())
    return " ".join(formatted)


def generate_short_description(display_name: str) -> str:
    description = f"Help with {display_name} tasks"
    if len(description) < 25:
        description = f"Help with {display_name} tasks and workflows"
    if len(description) < 25:
        description = f"Help with {display_name} tasks with guidance"
    if len(description) > 64:
        description = f"Help with {display_name}"
    if len(description) > 64:
        description = f"{display_name} helper"
    if len(description) > 64:
        description = f"{display_name} tools"
    if len(description) > 64:
        suffix = " helper"
        trimmed = display_name[: 64 - len(suffix)].rstrip()
        description = f"{trimmed}{suffix}"
    if len(description) > 64:
        description = description[:64].rstrip()
    if len(description) < 25:
        description = f"{description} workflows"[:64].rstrip()
    return description


def read_frontmatter_name(skill_dir: Path) -> str | None:
    skill_md = skill_dir / "SKILL.md"
    if not skill_md.exists():
        print(f"[ERROR] SKILL.md not found in {skill_dir}")
        return None
    content = skill_md.read_text(encoding="utf-8")
    match = re.match(r"^---\n(.*?)\n---", content, re.DOTALL)
    if not match:
        print("[ERROR] Invalid SKILL.md frontmatter format.")
        return None
    for line in match.group(1).splitlines():
        name_match = re.match(r"^name:\s*(.+)$", line.strip())
        if name_match:
            val = name_match.group(1).strip()
            if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                val = val[1:-1]
            if val.strip():
                return val.strip()
    print("[ERROR] Frontmatter 'name' is missing or invalid.")
    return None


def parse_interface_overrides(raw_overrides: list[str]) -> tuple[dict[str, str] | None, list[str] | None]:
    overrides: dict[str, str] = {}
    optional_order: list[str] = []
    for item in raw_overrides:
        if "=" not in item:
            print(f"[ERROR] Invalid interface override '{item}'. Use key=value.")
            return None, None
        key, value = item.split("=", 1)
        key = key.strip()
        value = value.strip()
        if not key:
            print(f"[ERROR] Invalid interface override '{item}'. Key is empty.")
            return None, None
        if key not in ALLOWED_INTERFACE_KEYS:
            allowed = ", ".join(sorted(ALLOWED_INTERFACE_KEYS))
            print(f"[ERROR] Unknown interface field '{key}'. Allowed: {allowed}")
            return None, None
        overrides[key] = value
        if key not in ("display_name", "short_description") and key not in optional_order:
            optional_order.append(key)
    return overrides, optional_order


def write_openai_yaml(
    skill_dir: Path,
    skill_name: str,
    raw_overrides: list[str],
    *,
    force: bool = False,
) -> Path | None:
    overrides, optional_order = parse_interface_overrides(raw_overrides)
    if overrides is None or optional_order is None:
        return None

    output_path = Path(skill_dir) / "agents" / "openai.yaml"
    if output_path.exists() and not force:
        existing = output_path.read_text(encoding="utf-8")
        if re.search(r"(?m)^(?:policy|dependencies):", existing):
            print(
                f"[ERROR] {output_path} contains 'policy' or 'dependencies' sections. "
                "Edit it in place to preserve them, or pass --force to overwrite."
            )
            return None

    display_name = overrides.get("display_name") or format_display_name(skill_name)
    short_description = overrides.get("short_description") or generate_short_description(display_name)

    if not (25 <= len(short_description) <= 64):
        print(f"[ERROR] short_description must be 25-64 characters (got {len(short_description)}).")
        return None

    default_prompt = overrides.get("default_prompt")
    if default_prompt is not None and f"${skill_name}" not in default_prompt:
        print(f"[ERROR] default_prompt must explicitly mention '${skill_name}'.")
        return None

    interface_lines = [
        "interface:",
        f"  display_name: {yaml_quote(display_name)}",
        f"  short_description: {yaml_quote(short_description)}",
    ]

    for key in optional_order:
        value = overrides.get(key)
        if value is not None:
            interface_lines.append(f"  {key}: {yaml_quote(value)}")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text("\n".join(interface_lines) + "\n", encoding="utf-8")
    print("[OK] Created agents/openai.yaml")
    return output_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Create agents/openai.yaml for a skill directory.")
    parser.add_argument("skill_dir", help="Path to the skill directory")
    parser.add_argument("--name", help="Skill name override (defaults to SKILL.md frontmatter)")
    parser.add_argument(
        "--interface",
        action="append",
        default=[],
        help="Interface override in key=value format (repeatable)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Overwrite an existing agents/openai.yaml even if it has policy or dependencies",
    )
    args = parser.parse_args()

    skill_dir = Path(args.skill_dir).resolve()
    if not skill_dir.exists():
        print(f"[ERROR] Skill directory not found: {skill_dir}")
        sys.exit(1)
    if not skill_dir.is_dir():
        print(f"[ERROR] Path is not a directory: {skill_dir}")
        sys.exit(1)

    skill_name = args.name or read_frontmatter_name(skill_dir)
    if not skill_name:
        sys.exit(1)

    result = write_openai_yaml(skill_dir, skill_name, args.interface, force=args.force)
    sys.exit(0 if result else 1)


if __name__ == "__main__":
    main()
