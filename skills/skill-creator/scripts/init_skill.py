#!/usr/bin/env python3
"""
Skill Initializer - Scaffolds a new Agent Skill directory cleanly.

Usage:
    python3 init_skill.py <skill-name> --path <output-dir> [--resources scripts,references,assets] [--examples] [--interface key=value] [--no-openai-yaml]
"""

import argparse
import re
import sys
from pathlib import Path

from generate_openai_yaml import write_openai_yaml

MAX_SKILL_NAME_LENGTH = 64
ALLOWED_RESOURCES = {"scripts", "references", "assets"}

SKILL_TEMPLATE = """---
name: {skill_name}
description: "Use when [TODO: specific triggering conditions, symptoms, and user intent — never summarize the workflow]."
---

# {skill_title}

[TODO: Add concise, non-obvious guidance, constraints, and links to supporting resources only when relevant.]
"""

EXAMPLE_SCRIPT = '''#!/usr/bin/env python3
"""Placeholder helper script for {skill_name}. Replace or delete before shipping."""


def main() -> None:
    print("Placeholder script for {skill_name}")


if __name__ == "__main__":
    main()
'''

EXAMPLE_REFERENCE = """# Reference for {skill_title}

[TODO: Replace with maintained, task-specific schemas, policies, or edge-case guidance—or delete if unused.]
"""


def normalize_skill_name(skill_name: str) -> str:
    normalized = skill_name.strip().lower()
    normalized = re.sub(r"[^a-z0-9]+", "-", normalized)
    normalized = normalized.strip("-")
    normalized = re.sub(r"-{2,}", "-", normalized)
    return normalized


def title_case_skill_name(skill_name: str) -> str:
    return " ".join(word.capitalize() for word in skill_name.split("-"))


def parse_resources(raw_resources: str) -> list[str]:
    if not raw_resources:
        return []
    resources = [item.strip() for item in raw_resources.split(",") if item.strip()]
    invalid = sorted({item for item in resources if item not in ALLOWED_RESOURCES})
    if invalid:
        allowed = ", ".join(sorted(ALLOWED_RESOURCES))
        print(f"[ERROR] Unknown resource type(s): {', '.join(invalid)}")
        print(f"   Allowed: {allowed}")
        sys.exit(1)
    deduped = []
    seen = set()
    for resource in resources:
        if resource not in seen:
            deduped.append(resource)
            seen.add(resource)
    return deduped


def create_resource_dirs(
    skill_dir: Path,
    skill_name: str,
    skill_title: str,
    resources: list[str],
    include_examples: bool,
) -> None:
    for resource in resources:
        resource_dir = skill_dir / resource
        resource_dir.mkdir(exist_ok=True)
        if resource == "scripts" and include_examples:
            example_script = resource_dir / "example.py"
            example_script.write_text(EXAMPLE_SCRIPT.format(skill_name=skill_name), encoding="utf-8")
            example_script.chmod(0o755)
            print("[OK] Created scripts/example.py")
        elif resource == "references" and include_examples:
            example_ref = resource_dir / "reference.md"
            example_ref.write_text(EXAMPLE_REFERENCE.format(skill_title=skill_title), encoding="utf-8")
            print("[OK] Created references/reference.md")
        else:
            print(f"[OK] Created {resource}/")


def init_skill(
    skill_name: str,
    path: str,
    resources: list[str],
    include_examples: bool,
    interface_overrides: list[str],
    create_openai_yaml: bool,
) -> Path | None:
    skill_dir = Path(path).resolve() / skill_name
    if skill_dir.exists():
        print(f"[ERROR] Skill directory already exists: {skill_dir}")
        return None

    try:
        skill_dir.mkdir(parents=True, exist_ok=False)
        print(f"[OK] Created skill directory: {skill_dir}")
    except Exception as exc:
        print(f"[ERROR] Error creating directory: {exc}")
        return None

    skill_title = title_case_skill_name(skill_name)
    skill_md_path = skill_dir / "SKILL.md"
    try:
        skill_md_path.write_text(
            SKILL_TEMPLATE.format(skill_name=skill_name, skill_title=skill_title),
            encoding="utf-8",
        )
        print("[OK] Created SKILL.md")
    except Exception as exc:
        print(f"[ERROR] Error creating SKILL.md: {exc}")
        return None

    if create_openai_yaml:
        try:
            if not write_openai_yaml(skill_dir, skill_name, interface_overrides):
                return None
        except Exception as exc:
            print(f"[ERROR] Error creating agents/openai.yaml: {exc}")
            return None

    if resources:
        try:
            create_resource_dirs(skill_dir, skill_name, skill_title, resources, include_examples)
        except Exception as exc:
            print(f"[ERROR] Error creating resource directories: {exc}")
            return None

    print(f"\n[OK] Skill '{skill_name}' initialized at {skill_dir}")
    print("Next: replace [TODO: ...] items in SKILL.md, add needed resources, and run scripts/quick_validate.py.")
    return skill_dir


def main() -> None:
    parser = argparse.ArgumentParser(description="Initialize a new Agent Skill directory.")
    parser.add_argument("skill_name", help="Skill name (normalized to kebab-case)")
    parser.add_argument("--path", required=True, help="Parent directory for the new skill")
    parser.add_argument("--resources", default="", help="Comma-separated list: scripts,references,assets")
    parser.add_argument("--examples", action="store_true", help="Create placeholder files inside requested dirs")
    parser.add_argument("--interface", action="append", default=[], help="agents/openai.yaml interface key=value")
    parser.add_argument("--no-openai-yaml", action="store_true", help="Skip creating agents/openai.yaml")
    args = parser.parse_args()

    raw_skill_name = args.skill_name
    skill_name = normalize_skill_name(raw_skill_name)
    if not skill_name:
        print("[ERROR] Skill name must include at least one letter or digit.")
        sys.exit(1)
    if len(skill_name) > MAX_SKILL_NAME_LENGTH:
        print(
            f"[ERROR] Skill name '{skill_name}' is too long ({len(skill_name)} chars; max {MAX_SKILL_NAME_LENGTH})."
        )
        sys.exit(1)
    if skill_name != raw_skill_name:
        print(f"Note: Normalized skill name from '{raw_skill_name}' to '{skill_name}'.")

    resources = parse_resources(args.resources)
    if args.examples and not resources:
        print("[ERROR] --examples requires --resources to be set.")
        sys.exit(1)

    result = init_skill(
        skill_name=skill_name,
        path=args.path,
        resources=resources,
        include_examples=args.examples,
        interface_overrides=args.interface,
        create_openai_yaml=not args.no_openai_yaml,
    )
    sys.exit(0 if result else 1)


if __name__ == "__main__":
    main()
