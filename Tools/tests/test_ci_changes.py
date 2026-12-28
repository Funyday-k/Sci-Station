"""Unit tests for Tools/scripts/classify-ci-changes.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType
import unittest

ROOT = Path(__file__).resolve().parents[2]


def load_classifier() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "classify_ci_changes", ROOT / "Tools/scripts/classify-ci-changes.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


classifier = load_classifier()


class ClassifyCIChangesTests(unittest.TestCase):
    def test_docs_and_hygiene_only_skips_heavy_native_jobs(self) -> None:
        plan = classifier.classify_changes(
            [
                "docs/DEVELOPER.md", "README.md", "Tools/tests/test_governance.py",
                "jsconfig.json", "Tools/scripts/check-js-types.sh", "Tools/types/window-seams.d.ts",
            ],
            event_name="pull_request",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": False,
                "run_windows": False,
                "run_ui_baselines": False,
                "macos_install_mode": "none",
            },
        )

    def test_windows_only_skips_macos_jobs(self) -> None:
        plan = classifier.classify_changes(
            [
                "tests/windows/navigation-smoke.ps1",
                "internal/desktop/window_windows.go",
                "Tools/scripts/package-windows-release.ps1",
            ],
            event_name="pull_request",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": False,
                "run_windows": True,
                "run_ui_baselines": False,
                "macos_install_mode": "none",
            },
        )

    def test_macos_packaging_runs_full_macos_install_and_skips_windows(self) -> None:
        plan = classifier.classify_changes(
            ["packaging/macos/build.sh", "Tools/scripts/package-release.sh"],
            event_name="pull_request",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": True,
                "run_windows": False,
                "run_ui_baselines": False,
                "macos_install_mode": "all",
            },
        )

    def test_ui_pr_runs_visual_baselines_and_skips_macos_install_gate(self) -> None:
        plan = classifier.classify_changes(
            ["web/static/research.css", "web/static/modules/lab/entry.js"],
            event_name="pull_request",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": True,
                "run_windows": True,
                "run_ui_baselines": True,
                "macos_install_mode": "none",
            },
        )

    def test_modern_frontend_pr_runs_visual_baselines(self) -> None:
        plan = classifier.classify_changes(
            ["frontend/src/pages/settings/SettingsPage.tsx"],
            event_name="pull_request",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": True,
                "run_windows": True,
                "run_ui_baselines": True,
                "macos_install_mode": "none",
            },
        )

    def test_domain_go_pr_skips_visual_baselines_and_macos_install_gate(self) -> None:
        plan = classifier.classify_changes(
            ["internal/research/papers.go", "internal/meeting/runner.go"],
            event_name="pull_request",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": True,
                "run_windows": True,
                "run_ui_baselines": False,
                "macos_install_mode": "none",
            },
        )

    def test_desktop_runtime_pr_runs_zip_install_gate_only(self) -> None:
        plan = classifier.classify_changes(
            ["internal/desktop/api.go", "cmd/sci-station/main.go"],
            event_name="pull_request",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": True,
                "run_windows": True,
                "run_ui_baselines": False,
                "macos_install_mode": "zip",
            },
        )

    def test_push_to_main_with_code_runs_full_macos_install_gate(self) -> None:
        plan = classifier.classify_changes(
            ["internal/research/papers.go"],
            event_name="push",
            ref="refs/heads/main",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": True,
                "run_windows": True,
                "run_ui_baselines": False,
                "macos_install_mode": "all",
            },
        )

    def test_dev_push_preserves_path_based_checks(self) -> None:
        for path, install_mode in (
            ("docs/GOVERNANCE.md", "none"),
            ("internal/research/papers.go", "none"),
            ("internal/desktop/api.go", "zip"),
            (".github/workflows/macos-ci.yml", "all"),
        ):
            with self.subTest(path=path):
                plan = classifier.classify_changes([path], event_name="push", ref="refs/heads/dev")
                self.assertEqual(plan, classifier.classify_changes([path], event_name="pull_request"))
                self.assertEqual(plan["macos_install_mode"], install_mode)

    def test_push_to_main_docs_only_skips_native_jobs(self) -> None:
        plan = classifier.classify_changes(
            ["docs/GOVERNANCE.md"],
            event_name="push",
            ref="refs/heads/main",
        )
        self.assertEqual(
            plan,
            {
                "run_macos": False,
                "run_windows": False,
                "run_ui_baselines": False,
                "macos_install_mode": "none",
            },
        )

    def test_workflow_dispatch_or_missing_diff_falls_back_to_full_run(self) -> None:
        self.assertEqual(
            classifier.classify_changes(["docs/GOVERNANCE.md"], event_name="workflow_dispatch"),
            classifier.FULL_RUN,
        )
        self.assertEqual(
            classifier.classify_changes(None, event_name="pull_request"),
            classifier.FULL_RUN,
        )
        self.assertEqual(
            classifier.classify_changes([], event_name="pull_request"),
            classifier.FULL_RUN,
        )

    def test_ci_workflow_or_classifier_change_runs_full_matrix(self) -> None:
        for path in (".github/workflows/macos-ci.yml", "Tools/scripts/classify-ci-changes.py"):
            with self.subTest(path=path):
                self.assertEqual(
                    classifier.classify_changes([path], event_name="pull_request"),
                    classifier.FULL_RUN,
                )


if __name__ == "__main__":
    unittest.main()
