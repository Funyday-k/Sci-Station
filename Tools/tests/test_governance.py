"""Regression tests for release and PR gates, using isolated repository fixtures."""

from __future__ import annotations

import importlib.util
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import textwrap
from types import ModuleType
import unittest

ROOT = Path(__file__).resolve().parents[2]
_BASH_UNSET = object()
_BASH_PATH: str | None | object = _BASH_UNSET


def find_bash() -> str | None:
    """Locate a working bash executable on POSIX or Windows (e.g. Git Bash)."""
    global _BASH_PATH
    if _BASH_PATH is not _BASH_UNSET:
        return _BASH_PATH  # type: ignore[return-value]
    candidates: list[str] = []
    if found := shutil.which("bash"):
        candidates.append(found)
    if os.name == "nt":
        for env_key in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
            base = os.environ.get(env_key)
            if not base:
                continue
            for rel in (r"Git\bin\bash.exe", r"Git\usr\bin\bash.exe", r"Programs\Git\bin\bash.exe"):
                candidate = os.path.join(base, rel)
                if os.path.isfile(candidate):
                    candidates.append(candidate)
    seen: set[str] = set()
    for candidate in candidates:
        key = os.path.normcase(os.path.abspath(candidate))
        if key in seen:
            continue
        seen.add(key)
        try:
            probe = subprocess.run([candidate, "-c", "true"], capture_output=True, timeout=5)
        except OSError:
            continue
        if probe.returncode == 0:
            _BASH_PATH = candidate
            return candidate
    _BASH_PATH = None
    return None


def load_script(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, ROOT / "Tools/scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


versions = load_script("check-version-consistency")
traceability = load_script("check-pr-traceability")


class VersionGateTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        files = {
            "VERSION": "0.2.0\n",
            "CHANGELOG.md": "## [0.2.0] - 2026-09-10\n",
            "BUILD_NUMBER": "2\n",
            "README.md": "> 当前版本：0.2.0\n",
            "docs/README.en.md": "> Current version: 0.2.0\n",
        }
        for name, text in files.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")

    def test_release_notes_remain_utf8_under_a_legacy_locale(self) -> None:
        script = self.root / "Tools/scripts/check-version-consistency.py"
        script.parent.mkdir(parents=True)
        script.write_bytes((ROOT / "Tools/scripts/check-version-consistency.py").read_bytes())
        note = "安装说明 · 科研工作台"
        (self.root / "CHANGELOG.md").write_text(f"## [0.2.0] - 2026-11-30\n\n{note}\n", encoding="utf-8")
        output = self.root / "notes.md"
        result = subprocess.run(
            [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", str(script),
             "--tag", "v0.2.0", "--release-notes", str(output)],
            env={**os.environ, "LC_ALL": "C", "PYTHONCOERCECLOCALE": "0", "PYTHONUTF8": "0"},
            capture_output=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(output.read_text(encoding="utf-8"), note + "\n")

    def test_version_sources_pass(self) -> None:
        self.assertEqual(versions.check_versions(self.root, "v0.2.0"), [])

    def test_wrong_or_injected_tag_is_rejected(self) -> None:
        for tag in ["v0.1.0", "v0.2.0-rc.1", "$(touch unexpected)"]:
            self.assertTrue(versions.check_versions(self.root, tag))

    def test_invalid_build_number_is_rejected(self) -> None:
        for build_number in ["", "one", "0", "02", "2.0", "2\n3"]:
            with self.subTest(build_number=build_number):
                (self.root / "BUILD_NUMBER").write_text(f"{build_number}\n", encoding="utf-8")
                self.assertTrue(versions.check_versions(self.root))

    def test_readme_drift_is_rejected(self) -> None:
        (self.root / "README.md").write_text("> 当前版本：0.1.0\n", encoding="utf-8")
        self.assertTrue(versions.check_versions(self.root))

    def test_tag_without_release_notes_is_rejected(self) -> None:
        (self.root / "CHANGELOG.md").write_text("## [Unreleased]\n", encoding="utf-8")
        self.assertEqual(versions.check_versions(self.root), [])
        self.assertTrue(versions.check_versions(self.root, "v0.2.0"))

    def test_beta_notes_use_only_the_exact_dated_section(self) -> None:
        (self.root / "VERSION").write_text("0.1.0-beta\n", encoding="utf-8")
        (self.root / "README.md").write_text("> 当前版本：0.1.0-beta\n", encoding="utf-8")
        (self.root / "docs/README.en.md").write_text("> Current version: 0.1.0-beta\n", encoding="utf-8")
        (self.root / "CHANGELOG.md").write_text(
            "## [Unreleased]\n\nUpcoming work\n\n"
            "## [0.1.0-beta] - 2026-11-30\n\n### Added\n\n- Current beta changes.\n\n"
            "## [0.2.0] - 2026-09-10\n\nHistorical release notes.\n",
            encoding="utf-8",
        )
        self.assertEqual(versions.check_versions(self.root, "v0.1.0-beta"), [])
        self.assertTrue(versions.check_versions(self.root, "v0.1.0"))
        self.assertEqual(versions.release_notes(self.root, "0.1.0-beta"), "### Added\n\n- Current beta changes.")

    def test_version_grammar_matches_macos_bundle_conversion(self) -> None:
        bash = find_bash()
        if bash is None:
            self.skipTest("bash is not available on this host")
        script = ROOT / "Tools/scripts/release-version.sh"
        for version, expected in [
            ("0.2.0", "0.2.0"), ("0.1.0-beta", "0.1.0"), ("0.1.0-beta.2", "0.1.0"),
            ("0.1.0-rc.10", "0.1.0"), ("0.1.0-beta.0", None), ("0.1.0-beta.01", None),
            ("0.1.0-rc", None), ("0.1.0-rc.0", None), ("0.1.0-alpha.1", None), ("00.1.0", None),
        ]:
            with self.subTest(version=version):
                output = subprocess.run(
                    [bash, "-c", 'source "$1"; macos_bundle_version "$2"', "bash", script.as_posix(), version],
                    capture_output=True, text=True, encoding="utf-8",
                )
                self.assertEqual(bool(versions.VERSION_PATTERN.fullmatch(version)), expected is not None)
                self.assertEqual(output.returncode == 0, expected is not None)
                self.assertEqual(output.stdout.strip(), expected or "")


class TraceabilityGateTests(unittest.TestCase):
    def test_empty_pr_template_does_not_pass(self) -> None:
        body = (ROOT / ".github/PULL_REQUEST_TEMPLATE.md").read_text(encoding="utf-8")
        self.assertFalse(traceability.has_reference(body, ROOT))
        self.assertFalse(traceability.has_reference("<!-- Closes #42 -->", ROOT))
        self.assertFalse(traceability.has_reference("`Closes #42`", ROOT))

    def test_real_issue_reference_passes(self) -> None:
        for body in ["Closes #42", "Refs #42", "https://github.com/Funyday-k/Sci-Station/issues/42"]:
            self.assertTrue(traceability.has_reference(body, ROOT))

    def test_missing_local_decision_or_anchor_is_rejected(self) -> None:
        for body in ["docs/rfcs/RFC-9999-missing.md", "docs/BACKLOG.md", "docs/BACKLOG.md#missing"]:
            self.assertFalse(traceability.has_reference(body, ROOT))

    def test_actual_backlog_and_decision_pass(self) -> None:
        for body in ["docs/BACKLOG.md#gov-001--repository-governance-and-delivery-gates", "docs/architecture/ADR-0001-repository-governance.md", "`docs/BACKLOG.md#gov-001--repository-governance-and-delivery-gates`"]:
            self.assertTrue(traceability.has_reference(body, ROOT))

    def test_live_pr_body_fetch_handles_missing_token_and_reads_live_response(self) -> None:
        self.assertIsNone(traceability.fetch_live_pr_body({"pull_request": {"number": 115}}, env={}))
        import io
        from unittest import mock

        payload = json.dumps({"body": "docs/architecture/ADR-0001-repository-governance.md"}).encode("utf-8")

        class FakeResponse(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        with mock.patch.object(traceability.urllib.request, "urlopen", return_value=FakeResponse(payload)) as patched:
            body = traceability.fetch_live_pr_body(
                {"pull_request": {"number": 115}},
                env={"GITHUB_TOKEN": "tok", "GITHUB_REPOSITORY": "Funyday-k/Sci-Station"},
            )
        self.assertEqual(body, "docs/architecture/ADR-0001-repository-governance.md")
        self.assertEqual(patched.call_args.args[0].full_url, "https://api.github.com/repos/Funyday-k/Sci-Station/pulls/115")


class WorkflowGovernanceTests(unittest.TestCase):
    def test_external_actions_use_immutable_refs(self) -> None:
        for workflow in sorted((ROOT / ".github/workflows").glob("*.yml")):
            for action in re.findall(r"^ *(?:- )?uses: *(\S+)", workflow.read_text(encoding="utf-8"), re.M):
                if not action.startswith("./"):
                    with self.subTest(workflow=workflow.name, action=action):
                        self.assertRegex(action, r"^[^@]+@[0-9a-f]{40}$")

    def test_protection_requires_the_aggregate_gate(self) -> None:
        settings = json.loads((ROOT / ".github/repository-settings.json").read_text(encoding="utf-8"))
        protection = settings["branch_protection"]
        self.assertTrue(protection["enforce_admins"])
        self.assertTrue(protection["required_status_checks"]["strict"])
        self.assertEqual(protection["required_status_checks"]["checks"], [{"context": "Required CI", "app_id": 15368}])

    def test_ci_and_traceability_cover_both_protected_branches(self) -> None:
        for name, event in (
            ("macos-ci.yml", "push"),
            ("macos-ci.yml", "pull_request"),
            ("pr-traceability.yml", "pull_request"),
        ):
            with self.subTest(workflow=name, event=event):
                workflow = (ROOT / ".github/workflows" / name).read_text(encoding="utf-8")
                triggers = workflow.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
                block = triggers.split(f"  {event}:\n", 1)[1]
                block = re.split(r"^  \w+:", block, maxsplit=1, flags=re.M)[0]
                branches = re.search(r"^    branches: \[([^\]]+)\]$", block, re.M)
                self.assertIsNotNone(branches)
                self.assertCountEqual([ref.strip() for ref in branches[1].split(",")], ["main", "dev"])
                self.assertNotRegex(block, r"(?m)^    paths(?:-ignore)?:")
                if event == "pull_request":
                    events = re.search(r"^    types: \[([^\]]+)\]$", block, re.M)
                    self.assertIsNotNone(events)
                    expected = ["opened", "synchronize", "reopened", "ready_for_review"]
                    if name == "pr-traceability.yml":
                        expected.append("edited")
                    self.assertCountEqual([item.strip() for item in events[1].split(",")], expected)

    def test_aggregate_waits_for_every_quality_job(self) -> None:
        workflow = (ROOT / ".github/workflows/macos-ci.yml").read_text(encoding="utf-8")
        jobs = set(re.findall(r"^  ([a-z][a-z0-9-]+):$", workflow.split("jobs:", 1)[1], re.M))
        aggregate = workflow.split("  required-ci:", 1)[1]
        self.assertIn("\n    name: Required CI\n", aggregate)
        dependencies = set(re.search(r"needs: \[([^\]]+)\]", aggregate)[1].replace(" ", "").split(","))
        self.assertEqual(dependencies, jobs - {"required-ci"})
        self.assertIn("if: ${{ always() }}", aggregate)
        self.assertNotIn("continue-on-error: true", workflow)

    def test_repository_hygiene_checks_js_types(self) -> None:
        workflow = (ROOT / ".github/workflows/macos-ci.yml").read_text(encoding="utf-8")
        hygiene = workflow.split("  repository-hygiene:\n", 1)[1].split("\n  traceability:", 1)[0]
        self.assertIn("run: Tools/scripts/check-js-types.sh", hygiene)

    def test_pr_description_edits_do_not_retrigger_full_desktop_ci(self) -> None:
        ci = (ROOT / ".github/workflows/macos-ci.yml").read_text(encoding="utf-8")
        trace = (ROOT / ".github/workflows/pr-traceability.yml").read_text(encoding="utf-8")
        pr_section = ci.split("pull_request:", 1)[1].split("permissions:", 1)[0]
        self.assertNotIn("edited", pr_section)
        self.assertIn("edited", trace)
        self.assertIn("check-pr-traceability.py", trace)
        self.assertNotIn("a6582a09e1a87d6aa26e4f7660109b2e6ce76327", ci)
        self.assertNotIn("make verify", ci)

    def test_public_release_is_certificate_free(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        build_script = (ROOT / "packaging/macos/build.sh").read_text(encoding="utf-8")
        package_script = (ROOT / "packaging/macos/package.sh").read_text(encoding="utf-8")
        combined = workflow + build_script + package_script
        for forbidden in ["DEVELOPER_ID_", "APPLE_NOTARY_", "notarytool", "stapler staple"]:
            self.assertNotIn(forbidden, combined)
        self.assertIn("--options runtime", build_script)
        self.assertIn("--sign -", build_script)
        self.assertIn("verify-release.sh", workflow)
        self.assertIn("actions/attest@", workflow)

    def test_minimum_macos_gates_exercise_the_installed_native_app(self) -> None:
        for name in ("macos-ci.yml", "release.yml"):
            workflow = (ROOT / ".github/workflows" / name).read_text(encoding="utf-8")
            with self.subTest(workflow=name):
                self.assertIn("Tools/scripts/test-release-install.sh --native-ui ", workflow)

    def test_windows_bootstrap_navigation_and_optional_setup_gate_run_before_upload(self) -> None:
        for name, job in (("macos-ci.yml", "windows-desktop"), ("release.yml", "windows-release")):
            workflow = (ROOT / ".github/workflows" / name).read_text(encoding="utf-8")
            windows = re.split(r"\n  [a-z][a-z0-9-]+:\n", workflow.split(f"  {job}:\n", 1)[1], maxsplit=1)[0]
            with self.subTest(workflow=name):
                bootstrap = windows.index("./tests/windows/ensure-webview2.ps1")
                native_smoke = windows.index("./tests/windows/navigation-smoke.ps1")
                setup_smoke = windows.index("./tests/windows/installer-smoke.ps1")
                upload = windows.index("actions/upload-artifact@")
                self.assertLess(bootstrap, native_smoke)
                self.assertLess(native_smoke, setup_smoke)
                self.assertLess(setup_smoke, upload)
                self.assertIn("if: ${{ steps.package.outputs.setup_path != '' }}", windows)
                self.assertNotIn("continue-on-error", windows)

    def test_publish_requires_the_minimum_os_and_provenance_gates(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        publish = workflow.split("  publish:", 1)[1]
        self.assertIn("needs: [release-package, minimum-macos-gate, windows-release, provenance]", publish)
        self.assertIn("needs: [release-package, minimum-macos-gate, windows-release]", workflow)
        self.assertIn('if gh release view "$RELEASE_TAG"', publish)
        self.assertIn("--verify-tag", publish)
        self.assertNotIn("--clobber", publish)

    def test_required_ci_builds_windows_on_windows_2025(self) -> None:
        workflow = (ROOT / ".github/workflows/macos-ci.yml").read_text(encoding="utf-8")
        release = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        windows = workflow.split("  windows-desktop:", 1)[1].split("  required-ci:", 1)[0]
        self.assertIn("runs-on: windows-2025", windows)
        self.assertIn("go-version-file: go.mod", windows)
        self.assertIn("Tools/scripts/package-windows-release.ps1", windows)
        self.assertIn("tests/windows/navigation-smoke.ps1 -Package", windows)
        self.assertIn("Windows 11 client was not directly tested on this runner.", windows)
        self.assertNotIn("tested on Windows 11", workflow + release)
        self.assertIn("runs-on: windows-2025", release)
        self.assertIn("windows-artifacts/*.zip", release)
        package = (ROOT / "Tools/scripts/package-windows-release.ps1").read_text(encoding="utf-8")
        smoke = (ROOT / "tests/windows/navigation-smoke.ps1").read_text(encoding="utf-8")
        self.assertIn("exit $code", package)
        self.assertIn("print-build", package)
        self.assertNotIn("Invoke-WebRequest", package + smoke)
        self.assertNotIn("windowscui", package + smoke)
        self.assertIn("Windows 11 client was not directly tested on this runner.", smoke)
        self.assertIn("SCI_STATION_WORKSPACE_REGISTRY", smoke)
        self.assertIn('ArgumentList.Add(\'app\')', smoke)

    def test_prerelease_flag_is_required_and_publish_uses_tagged_notes(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        package, publish = workflow.split("  publish:", 1)
        guard = '[[ "$RELEASE_TAG" == *-* && "$PRERELEASE" != true ]]'
        mac, windows = package.split("  windows-release:", 1)
        for job in (mac, windows, publish):
            self.assertIn(guard, job)
        self.assertIn('check-version-consistency.py --tag "$RELEASE_TAG" --release-notes', package)
        self.assertIn("PRERELEASE: ${{ needs.release-package.outputs.prerelease }}", publish)
        self.assertIn('--notes-file "$notes"', publish)
        self.assertNotIn("--generate-notes", publish)

    def test_publish_shell_rejects_prerelease_tags_with_stable_flag(self) -> None:
        bash = find_bash()
        if bash is None:
            self.skipTest("bash is not available on this host")
        workflow = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        publish = textwrap.dedent(workflow.split("  publish:", 1)[1].split("        run: |\n", 1)[1])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            artifacts = root / "release-artifacts"
            artifacts.mkdir()
            for name in ("app.zip", "app.dmg", "app.zip.sha256", "app.dmg.sha256"):
                (artifacts / name).touch()
            windows = root / "windows-artifacts"
            windows.mkdir()
            (windows / "app-windows.zip").touch()
            (windows / "app-windows.zip.sha256").touch()
            (artifacts / "RELEASE_NOTES.md").write_text("Beta notes.\n", encoding="utf-8", newline="\n")
            fake_gh = root / "gh"
            fake_gh.write_text("#!/bin/bash\ntouch gh-was-called\n", encoding="utf-8", newline="\n")
            fake_gh.chmod(0o755)
            for tag in ("v0.1.0-beta", "v0.3.0-beta.2", "v0.3.0-rc.1"):
                with self.subTest(tag=tag):
                    result = subprocess.run(
                        [bash, "-c", publish], cwd=root, capture_output=True, text=True, encoding="utf-8",
                        env=dict(os.environ, PATH=f"{root}{os.pathsep}{os.environ['PATH']}", RELEASE_TAG=tag, PRERELEASE="false"),
                    )
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("Beta and rc tags must be published as prereleases.", result.stderr)
                    self.assertFalse((root / "gh-was-called").exists())

    def test_publish_shell_requires_the_windows_zip(self) -> None:
        bash = find_bash()
        if bash is None:
            self.skipTest("bash is not available on this host")
        workflow = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        publish = textwrap.dedent(workflow.split("  publish:", 1)[1].split("        run: |\n", 1)[1])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            artifacts = root / "release-artifacts"
            artifacts.mkdir()
            for name in ("app.zip", "app.dmg", "app.zip.sha256", "app.dmg.sha256"):
                (artifacts / name).touch()
            (root / "windows-artifacts").mkdir()
            (artifacts / "RELEASE_NOTES.md").write_text("Notes.\n", encoding="utf-8", newline="\n")
            fake_gh = root / "gh"
            fake_gh.write_text("#!/bin/bash\ntouch gh-was-called\n", encoding="utf-8", newline="\n")
            fake_gh.chmod(0o755)
            result = subprocess.run(
                [bash, "-c", publish], cwd=root, capture_output=True, text=True, encoding="utf-8",
                env=dict(os.environ, PATH=f"{root}{os.pathsep}{os.environ['PATH']}", RELEASE_TAG="v0.2.0", PRERELEASE="true"),
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Windows ZIP", result.stderr)
            self.assertFalse((root / "gh-was-called").exists())


if __name__ == "__main__":
    unittest.main()
