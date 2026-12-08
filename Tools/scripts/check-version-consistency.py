#!/usr/bin/env python3
"""Check the desktop version, build number, and release tag."""

from __future__ import annotations

import argparse
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
VERSION_PATTERN = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-beta(?:\.[1-9][0-9]*)?|-rc\.[1-9][0-9]*)?")


def release_notes(root: Path, version: str) -> str | None:
    """Return only the dated changelog entry for this exact version."""
    changelog = (root / "CHANGELOG.md").read_text(encoding="utf-8")
    headings = list(re.finditer(rf"^## \[{re.escape(version)}\] - [0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}$", changelog, re.M))
    if len(headings) != 1:
        return None
    remainder = changelog[headings[0].end():]
    next_heading = re.search(r"^## ", remainder, re.M)
    return remainder[:next_heading.start() if next_heading else None].strip()


def check_versions(root: Path, tag: str | None = None) -> list[str]:
    """Return inconsistencies without importing or executing package code."""
    errors: list[str] = []
    version = (root / "VERSION").read_text(encoding="utf-8").removesuffix("\n")
    if not VERSION_PATTERN.fullmatch(version):
        errors.append("VERSION must contain MAJOR.MINOR.PATCH with optional -beta, -beta.N or -rc.N suffix")
    if tag is not None and tag != f"v{version}":
        errors.append(f"Release tag {tag!r} does not match VERSION v{version}")
    if tag is not None and release_notes(root, version) is None:
        errors.append("Tagged releases require one dated CHANGELOG entry for VERSION")
    build_number = (root / "BUILD_NUMBER").read_text(encoding="utf-8").removesuffix("\n")
    if not re.fullmatch(r"[1-9][0-9]*", build_number):
        errors.append("BUILD_NUMBER must contain a positive decimal integer")
    for path, label in [("README.md", "当前版本"), ("docs/README.en.md", "Current version")]:
        text = (root / path).read_text(encoding="utf-8")
        matches = re.findall(rf"^> {label}[:：]\s*(\S+)\s*$", text, re.M)
        if matches != [version]:
            errors.append(f"{path} version header must mirror VERSION")
    return errors


def main() -> int:
    """Validate repository versions and optionally a release tag."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag")
    parser.add_argument("--release-notes", type=Path, help="Write this tagged version's changelog entry to a file")
    args = parser.parse_args()
    if args.release_notes is not None and args.tag is None:
        parser.error("--release-notes requires --tag")
    try:
        errors = check_versions(ROOT, args.tag)
        if not errors and args.release_notes is not None:
            args.release_notes.write_text((release_notes(ROOT, args.tag[1:]) or "") + "\n", encoding="utf-8")
    except (OSError, ValueError) as error:
        errors = [str(error)]
    for error in errors:
        print(f"error: {error}", file=sys.stderr)
    if not errors:
        print("Desktop version and build number checks passed.")
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
