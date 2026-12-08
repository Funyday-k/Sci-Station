#!/usr/bin/env python3
"""Classify changed repository paths to skip unrelated heavy CI jobs safely."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

ZERO_SHA = "0" * 40

DOCS_ONLY_FILES = frozenset({
    "README.md",
    "CHANGELOG.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "CODE_OF_CONDUCT.md",
    "AGENTS.md",
    "CLAUDE.md",
    ".github/CODEOWNERS",
    ".github/PULL_REQUEST_TEMPLATE.md",
})

HYGIENE_ONLY_FILES = frozenset({
    "jsconfig.json",
    "Tools/scripts/check-js-types.sh",
    "Tools/scripts/check-docs-hygiene.py",
    "Tools/scripts/check-version-consistency.py",
    "Tools/scripts/check-frontend-metrics.py",
    "Tools/scripts/check-pr-traceability.py",
    "Tools/scripts/check-repository-hygiene.sh",
    "Tools/scripts/check-release-build-number.sh",
    "Tools/scripts/test-release-build-number.sh",
    "Tools/frontend-metrics.json",
    ".github/workflows/pr-traceability.yml",
    ".github/repository-settings.json",
})

WINDOWS_ONLY_FILES = frozenset({
    "Tools/scripts/package-windows-release.ps1",
})

MACOS_ONLY_FILES = frozenset({
    "Tools/scripts/build-and-run.sh",
    "tests/smoke/macos/macos-close-driver.m",
    "tests/smoke/macos/macos-close-smoke.py",
    "tests/smoke/macos/macos-workflow-driver.m",
    "tests/unit/eventkit-darwin.m",
    "tests/unit/native-launch-darwin.m",
    "tests/unit/native-integrations.test.cjs",
    "tests/smoke/macos/scientific-markdown-darwin.m",
    "tests/smoke/macos/scientific-markdown-wkwebview-smoke.cjs",
    "tests/smoke/macos/package-install-smoke.py",
    "tests/smoke/macos/workstation-native-menu-smoke.cjs",
    "tests/smoke/macos/workstation-storage-smoke.cjs",
    "tests/smoke/macos/workstation-workbench-smoke.cjs",
    "tests/smoke/macos/workbench-visual-baselines-smoke.cjs",
    "tests/unit/workbench-visual-baselines.test.cjs",
    "tests/smoke/macos/workbench-content-baselines.cjs",
    "Tools/scripts/package-release.sh",
    "Tools/scripts/verify-release.sh",
    "Tools/scripts/test-release-install.sh",
    "Tools/scripts/macos-release-artifacts.sh",
    "Tools/scripts/run-browser-smokes.sh",
    "Makefile",
})

UI_BASELINE_FILES = frozenset({
    "tests/smoke/macos/workbench-visual-baselines-smoke.cjs",
    "tests/unit/workbench-visual-baselines.test.cjs",
    "tests/smoke/macos/workbench-content-baselines.cjs",
    ".github/workflows/macos-ci.yml",
    "Tools/scripts/classify-ci-changes.py",
})

MACOS_INSTALL_FULL_FILES = frozenset({
    "Tools/scripts/package-release.sh",
    "Tools/scripts/verify-release.sh",
    "Tools/scripts/test-release-install.sh",
    "Tools/scripts/macos-release-artifacts.sh",
    "Tools/scripts/release-version.sh",
    "Tools/scripts/classify-ci-changes.py",
    "tests/smoke/macos/package-install-smoke.py",
    "VERSION",
    "BUILD_NUMBER",
    "LICENSE",
    "Makefile",
    ".github/workflows/macos-ci.yml",
    ".github/workflows/release.yml",
})

MACOS_INSTALL_ZIP_FILES = frozenset({
    "go.mod",
    "go.sum",
    "version.go",
})

FULL_RUN = {
    "run_macos": True,
    "run_windows": True,
    "run_ui_baselines": True,
    "macos_install_mode": "all",
}


def is_docs_or_hygiene_only(path: str) -> bool:
    return (
        path in DOCS_ONLY_FILES
        or path in HYGIENE_ONLY_FILES
        or path.startswith("docs/")
        or path.startswith(".github/ISSUE_TEMPLATE/")
        or path.startswith("Tools/tests/")
        or path.startswith("Tools/types/")
    )


def is_windows_only(path: str) -> bool:
    return (
        path in WINDOWS_ONLY_FILES
        or path.startswith("tests/windows/")
        or path.startswith("packaging/windows/")
        or path.endswith("_windows.go")
        or path.endswith("_windows_test.go")
    )


def is_macos_only(path: str) -> bool:
    return (
        path in MACOS_ONLY_FILES
        or path.startswith("packaging/macos/")
        or path.startswith("tests/installed-app-ui/")
        or path.endswith("_darwin.go")
        or path.endswith("_darwin_test.go")
    )


def is_ui_baseline_trigger(path: str) -> bool:
    return path in UI_BASELINE_FILES or path.startswith("web/static/") or path.startswith("frontend/")


def is_macos_install_full_trigger(path: str) -> bool:
    return (
        path in MACOS_INSTALL_FULL_FILES
        or path.startswith("packaging/macos/")
        or path.startswith("tests/installed-app-ui/")
    )


def is_macos_install_zip_trigger(path: str) -> bool:
    return (
        path in MACOS_INSTALL_ZIP_FILES
        or path.startswith("cmd/")
        or path.startswith("internal/desktop/")
        or path.startswith("internal/workspace/")
    )


def classify_changes(paths: list[str] | None, *, event_name: str, ref: str = "") -> dict[str, bool | str]:
    """Return CI job flags for the given changed paths and GitHub event."""
    if event_name == "workflow_dispatch" or paths is None:
        return dict(FULL_RUN)

    normalized = [p.strip().removeprefix("./") for p in paths if p.strip()]
    if not normalized:
        return dict(FULL_RUN)

    run_macos = any(not is_docs_or_hygiene_only(p) and not is_windows_only(p) for p in normalized)
    run_windows = any(not is_docs_or_hygiene_only(p) and not is_macos_only(p) for p in normalized)
    run_ui_baselines = run_macos and any(is_ui_baseline_trigger(p) for p in normalized)

    if not run_macos:
        macos_install_mode = "none"
    elif (event_name == "push" and ref == "refs/heads/main") or any(is_macos_install_full_trigger(p) for p in normalized):
        macos_install_mode = "all"
    elif any(is_macos_install_zip_trigger(p) for p in normalized):
        macos_install_mode = "zip"
    else:
        macos_install_mode = "none"

    return {
        "run_macos": run_macos,
        "run_windows": run_windows,
        "run_ui_baselines": run_ui_baselines,
        "macos_install_mode": macos_install_mode,
    }


def changed_files_from_git(base_sha: str, head_sha: str = "HEAD") -> list[str] | None:
    if not base_sha or base_sha == ZERO_SHA:
        return None
    result = subprocess.run(
        ["git", "diff", "--name-only", base_sha, head_sha],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if result.returncode != 0:
        return None
    return [line for line in result.stdout.splitlines() if line.strip()]


def format_github_outputs(plan: dict[str, bool | str]) -> str:
    lines = []
    for key, value in plan.items():
        rendered = "true" if value is True else ("false" if value is False else str(value))
        lines.append(f"{key}={rendered}")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--event-name", default=os.environ.get("GITHUB_EVENT_NAME", ""))
    parser.add_argument("--ref", default=os.environ.get("GITHUB_REF", ""))
    parser.add_argument("--base-sha", default="")
    parser.add_argument("--head-sha", default="HEAD")
    parser.add_argument("--github-output", default=os.environ.get("GITHUB_OUTPUT", ""))
    parser.add_argument("--files", nargs="*", default=None)
    args = parser.parse_args(argv)

    paths = args.files if args.files is not None else changed_files_from_git(args.base_sha, args.head_sha)
    plan = classify_changes(paths, event_name=args.event_name, ref=args.ref)

    if args.github_output:
        with Path(args.github_output).open("a", encoding="utf-8") as handle:
            handle.write(format_github_outputs(plan))

    print(json.dumps({"event": args.event_name, "changed_count": None if paths is None else len(paths), **plan}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
