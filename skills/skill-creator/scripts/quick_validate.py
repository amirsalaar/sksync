#!/usr/bin/env python3
"""
Quick validation script for Agent Skills.

Checks YAML frontmatter spec compliance, directory-name match, unfinished
[TODO:...] placeholders outside fenced code blocks, optional agents/openai.yaml
constraints, post-compaction SKILL.md byte budget (20,000 bytes), and
context/portability hygiene warnings.
"""

import re
import sys
from pathlib import Path

try:
    import yaml  # type: ignore
except ImportError:
    yaml = None

MAX_SKILL_BYTES = 20_000
WARN_SKILL_BYTES = 15_000
WARN_SKILL_LINES = 500
WARN_DESCRIPTION_CHARS = 500

ALLOWED_PROPERTIES = {
    "name",
    "description",
    "version",
    "license",
    "allowed-tools",
    "metadata",
    "compatibility",
}

EAGER_AT_SKILL_LINK_RE = re.compile(r"(?<!\w)@(?:skills/[^\s)`\"']+|[^\s)`\"']*SKILL\.md)\b")
BARE_SCRIPT_INVOKE_RE = re.compile(
    r"(?m)^\s*(?:\$\s+)?(?:\./)?scripts/[A-Za-z0-9_.-]+\.(?:sh|py|js|ts)\b"
)


def _strip_fenced_code_blocks(text: str) -> str:
    return re.sub(r"```.*?```", "", text, flags=re.DOTALL)


def _has_unfinished_todo_in_body(body: str) -> bool:
    """Return True if a standalone [TODO:...] placeholder appears outside fenced code blocks."""
    fence_marker = None
    fence_length = 0
    for line in body.splitlines():
        fence = re.match(r"^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*)$", line)
        if fence:
            marker = fence.group(1)
            if fence_marker is None:
                fence_marker = marker[0]
                fence_length = len(marker)
            elif (
                marker[0] == fence_marker
                and len(marker) >= fence_length
                and not fence.group(2).strip()
            ):
                fence_marker = None
                fence_length = 0
            continue

        if fence_marker is None and re.fullmatch(r"[ ]{0,3}\[TODO:[^\n]*\][ \t]*", line):
            return True
    return False


def _parse_frontmatter_stdlib(frontmatter_text: str) -> dict:
    """Minimal fallback YAML frontmatter parser when PyYAML is unavailable."""
    data: dict[str, object] = {}
    lines = frontmatter_text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            i += 1
            continue
        if line[0].isspace():
            i += 1
            continue
        if ":" not in line:
            raise ValueError(f"Invalid frontmatter line: {line}")
        key, raw_val = line.split(":", 1)
        key = key.strip()
        val = raw_val.strip()
        if val in ("|", ">", "|-", ">-"):
            block_lines = []
            i += 1
            while i < len(lines) and (lines[i].startswith(" ") or lines[i].startswith("\t") or not lines[i].strip()):
                block_lines.append(lines[i].strip())
                i += 1
            joiner = "\n" if val.startswith("|") else " "
            data[key] = joiner.join(part for part in block_lines if part).strip()
            continue
        if val == "":
            nested_lines = []
            i += 1
            while i < len(lines) and (lines[i].startswith(" ") or lines[i].startswith("\t") or not lines[i].strip()):
                if lines[i].strip():
                    nested_lines.append(lines[i].strip())
                i += 1
            data[key] = nested_lines
            continue
        if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
            val = val[1:-1]
        data[key] = val
        i += 1
    return data


def _load_frontmatter(frontmatter_text: str) -> tuple[dict | None, str | None]:
    if yaml is not None:
        try:
            parsed = yaml.safe_load(frontmatter_text)
        except yaml.YAMLError as e:
            return None, f"Invalid YAML in frontmatter: {e}"
    else:
        try:
            parsed = _parse_frontmatter_stdlib(frontmatter_text)
        except ValueError as e:
            return None, f"Invalid YAML in frontmatter: {e}"
    if not isinstance(parsed, dict):
        return None, "Frontmatter must be a YAML dictionary"
    return parsed, None


def _validate_openai_yaml(skill_path: Path, skill_name: str) -> str | None:
    """Validate optional agents/openai.yaml if present. Returns error message or None."""
    openai_yaml = skill_path / "agents" / "openai.yaml"
    if not openai_yaml.exists():
        return None

    text = openai_yaml.read_text(encoding="utf-8")
    short_desc: str | None = None
    default_prompt: str | None = None

    if yaml is not None:
        try:
            data = yaml.safe_load(text)
        except yaml.YAMLError as e:
            return f"Invalid YAML in agents/openai.yaml: {e}"
        if not isinstance(data, dict):
            return "agents/openai.yaml must be a YAML mapping"
        iface = data.get("interface")
        if iface is not None:
            if not isinstance(iface, dict):
                return "agents/openai.yaml 'interface' must be a mapping"
            if "short_description" in iface:
                if not isinstance(iface["short_description"], str):
                    return "agents/openai.yaml interface.short_description must be a string"
                short_desc = iface["short_description"]
            if "default_prompt" in iface:
                if not isinstance(iface["default_prompt"], str):
                    return "agents/openai.yaml interface.default_prompt must be a string"
                default_prompt = iface["default_prompt"]
        policy = data.get("policy")
        if policy is not None:
            if not isinstance(policy, dict):
                return "agents/openai.yaml 'policy' must be a mapping"
            if "allow_implicit_invocation" in policy and not isinstance(
                policy["allow_implicit_invocation"], bool
            ):
                return "agents/openai.yaml policy.allow_implicit_invocation must be a boolean"
    else:
        for line in text.splitlines():
            m = re.match(r"^\s+short_description:\s*(.+)$", line)
            if m:
                val = m.group(1).strip()
                if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                    val = val[1:-1]
                short_desc = val
            m = re.match(r"^\s+default_prompt:\s*(.+)$", line)
            if m:
                val = m.group(1).strip()
                if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                    val = val[1:-1]
                default_prompt = val
            m = re.match(r"^\s+allow_implicit_invocation:\s*(.+)$", line)
            if m and m.group(1).strip().lower() not in ("true", "false"):
                return "agents/openai.yaml policy.allow_implicit_invocation must be true or false"

    if short_desc is not None and not (25 <= len(short_desc) <= 64):
        return (
            f"agents/openai.yaml interface.short_description must be 25-64 characters "
            f"(got {len(short_desc)})"
        )
    if default_prompt is not None and f"${skill_name}" not in default_prompt:
        return f"agents/openai.yaml interface.default_prompt must explicitly mention '${skill_name}'"
    return None


def validate_skill(skill_path, *, max_bytes: int = MAX_SKILL_BYTES):
    """Validate a skill directory. Returns (is_valid: bool, message: str)."""
    skill_path = Path(skill_path).resolve()

    skill_md = skill_path / "SKILL.md"
    if not skill_md.exists():
        return False, "SKILL.md not found"

    raw_bytes = skill_md.read_bytes()
    content = raw_bytes.decode("utf-8")
    if not content.startswith("---"):
        return False, "No YAML frontmatter found"

    match = re.match(r"^---\n(.*?)\n---", content, re.DOTALL)
    if not match:
        return False, "Invalid frontmatter format"

    frontmatter_text = match.group(1)
    body = content[match.end() :]

    frontmatter, fm_error = _load_frontmatter(frontmatter_text)
    if fm_error or frontmatter is None:
        return False, fm_error or "Invalid frontmatter"

    unexpected_keys = set(frontmatter.keys()) - ALLOWED_PROPERTIES
    if unexpected_keys:
        return False, (
            f"Unexpected key(s) in SKILL.md frontmatter: {', '.join(sorted(unexpected_keys))}. "
            f"Allowed properties are: {', '.join(sorted(ALLOWED_PROPERTIES))}"
        )

    if "name" not in frontmatter:
        return False, "Missing 'name' in frontmatter"
    if "description" not in frontmatter:
        return False, "Missing 'description' in frontmatter"

    name = frontmatter.get("name", "")
    if not isinstance(name, str) or not name.strip():
        return False, "Name must be a non-empty string"
    name = name.strip()
    if not re.match(r"^[a-z0-9-]+$", name):
        return False, f"Name '{name}' should be kebab-case (lowercase letters, digits, and hyphens only)"
    if name.startswith("-") or name.endswith("-") or "--" in name:
        return False, f"Name '{name}' cannot start/end with hyphen or contain consecutive hyphens"
    if len(name) > 64:
        return False, f"Name is too long ({len(name)} characters). Maximum is 64 characters."
    if name != skill_path.name:
        return False, f"Name '{name}' does not match directory name '{skill_path.name}'"

    description = frontmatter.get("description", "")
    if not isinstance(description, str) or not description.strip():
        return False, "Description must be a non-empty string"
    description = description.strip()
    if "[TODO:" in description:
        return False, "Description contains an unfinished [TODO:...] placeholder"
    if "<" in description or ">" in description:
        return False, "Description cannot contain angle brackets (< or >)"
    if len(description) > 1024:
        return False, f"Description is too long ({len(description)} characters). Maximum is 1024 characters."

    if _has_unfinished_todo_in_body(body):
        return False, "SKILL.md instructions contain an unfinished [TODO:...] placeholder"

    compatibility = frontmatter.get("compatibility", "")
    if compatibility:
        if not isinstance(compatibility, str):
            return False, f"Compatibility must be a string, got {type(compatibility).__name__}"
        if len(compatibility) > 500:
            return False, f"Compatibility is too long ({len(compatibility)} characters). Maximum is 500 characters."

    openai_err = _validate_openai_yaml(skill_path, name)
    if openai_err:
        return False, openai_err

    byte_size = len(raw_bytes)
    if byte_size > max_bytes:
        return False, (
            f"SKILL.md is {byte_size} bytes, exceeding the {max_bytes}-byte post-compaction ceiling. "
            "Offload heavy reference material or conditional workflows into references/."
        )

    warnings: list[str] = []
    line_count = len(content.splitlines())
    if byte_size > WARN_SKILL_BYTES:
        warnings.append(f"SKILL.md is {byte_size} bytes (approaching {max_bytes}-byte ceiling)")
    if line_count > WARN_SKILL_LINES:
        warnings.append(f"SKILL.md has {line_count} lines (recommended <={WARN_SKILL_LINES})")
    if len(description) > WARN_DESCRIPTION_CHARS:
        warnings.append(
            f"Description is {len(description)} chars (recommended <={WARN_DESCRIPTION_CHARS} for routing budget)"
        )

    prose_only = _strip_fenced_code_blocks(body)
    prose_no_code = re.sub(r"`[^`]*`", "", prose_only)
    if EAGER_AT_SKILL_LINK_RE.search(prose_no_code):
        warnings.append("Found eager @ skill link in prose; reference sibling skills by name instead")

    if BARE_SCRIPT_INVOKE_RE.search(body):
        warnings.append(
            "Found bare scripts/... invocation without an interpreter prefix (use bash/python3/node scripts/...)"
        )

    if warnings:
        warning_lines = "\n".join(f"  - Warning: {w}" for w in warnings)
        return True, f"Skill is valid ({byte_size} bytes, {line_count} lines) with warnings:\n{warning_lines}"
    return True, f"Skill is valid! ({byte_size} bytes, {line_count} lines)"


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: python3 quick_validate.py <skill_directory>")
        sys.exit(1)

    valid, message = validate_skill(sys.argv[1])
    print(message)
    sys.exit(0 if valid else 1)
