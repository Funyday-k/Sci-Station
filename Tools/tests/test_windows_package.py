"""Checks for the Windows portable package contract."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import struct
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def load_verifier():
    path = ROOT / "Tools/scripts/verify-windows-package.py"
    spec = importlib.util.spec_from_file_location("verify_windows_package", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


verifier = load_verifier()


def pe32plus(subsystem: int, payload: bytes = b"") -> bytes:
    dos = bytearray(128)
    dos[0:2] = b"MZ"
    struct.pack_into("<I", dos, 0x3C, 128)
    coff = struct.pack("<HHIIIHH", 0x8664, 0, 0, 0, 0, 240, 0x22)
    optional = bytearray(240)
    struct.pack_into("<H", optional, 0, 0x20B)
    struct.pack_into("<H", optional, 68, subsystem)
    return bytes(dos) + b"PE\0\0" + coff + bytes(optional) + payload


def good_payload() -> bytes:
    return pe32plus(
        verifier.GUI_SUBSYSTEM,
        verifier.WEBVIEW_MARKERS[0] + verifier.WEBVIEW_MARKERS[1],
    )


class WindowsPackageContractTests(unittest.TestCase):
    def test_release_metadata_comes_from_go_mod_and_version_files(self) -> None:
        identity = verifier.read_identity(ROOT)
        self.assertEqual(identity["version"], (ROOT / "VERSION").read_text().removesuffix("\n"))
        self.assertEqual(identity["build_number"], (ROOT / "BUILD_NUMBER").read_text().removesuffix("\n"))
        self.assertEqual(identity["go_module"], "scistation.local/desktop")
        self.assertEqual(identity["go_version"], "1.26.0")
        flags = verifier.ldflags(identity)
        self.assertIn("-H windowsgui", flags)
        self.assertNotIn("windowscui", flags)
        self.assertIn(identity["build_id"], flags)
        self.assertEqual(
            verifier.archive_name(identity),
            f"Sci-Station-{identity['version']}-{identity['build_number']}-windows-amd64.zip",
        )
        self.assertIn("windows-2025 runner is Windows Server", verifier.CLIENT_TEST_CLAIM)
        self.assertNotIn("tested on Windows 11", verifier.CLIENT_TEST_CLAIM)

    def test_gui_subsystem_and_webview_loader_are_required(self) -> None:
        verifier.assert_desktop_executable(good_payload())
        with self.assertRaises(verifier.PackageRejected):
            verifier.assert_desktop_executable(pe32plus(3, verifier.WEBVIEW_MARKERS[0] + verifier.WEBVIEW_MARKERS[1]))
        with self.assertRaisesRegex(verifier.PackageRejected, "headless desktop stub"):
            verifier.assert_desktop_executable(good_payload() + verifier.STUB_MARKER)
        with self.assertRaisesRegex(verifier.PackageRejected, "Evergreen WebView2"):
            verifier.assert_desktop_executable(pe32plus(verifier.GUI_SUBSYSTEM, verifier.WEBVIEW_MARKERS[0]))

    def test_checksum_is_sha256_with_two_spaces_and_a_trailing_newline(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            artifact = Path(directory) / "Sci-Station.zip"
            artifact.write_bytes(b"package")
            sidecar = verifier.write_checksum(artifact)
            self.assertEqual(sidecar.read_bytes(), verifier.checksum_text(artifact).encode("ascii"))
            self.assertEqual(sidecar.read_bytes().count(b" "), 2)
            verifier.verify_checksum(artifact)
            sidecar.write_bytes(b"deadbeef  Sci-Station.zip\n")
            with self.assertRaises(verifier.PackageRejected):
                verifier.verify_checksum(artifact)

    def test_notices_cover_linked_modules_without_pinning_build_patch_versions(self) -> None:
        notices = verifier.read_notices(ROOT)
        buildinfo = "Sci-Station.exe: go1.26.1\n\tdep\tgithub.com/pdfcpu/pdfcpu\tv0.16.5\th1:example\n"
        verifier.assert_module_notices(buildinfo, notices)
        with self.assertRaisesRegex(verifier.PackageRejected, "example.org/new-module"):
            verifier.assert_module_notices(buildinfo + "\tdep\texample.org/new-module\tv1.0.0\t\n", notices)
        self.assertIn(b"Embedded Roboto Regular", notices)
        self.assertIn(b"internal/webview2/webviewloader/LICENSE", notices)

    def test_installer_stages_and_installs_the_same_notices(self) -> None:
        stage = (ROOT / "Tools/scripts/package-windows-release.ps1").read_text(encoding="utf-8")
        installer = (ROOT / "packaging/windows/sci-station.iss").read_text(encoding="utf-8")
        self.assertIn(f"Copy-Item -LiteralPath (Join-Path $Repository '{verifier.NOTICES_SOURCE.as_posix()}')", stage)
        self.assertIn(f'Source: "{{#SourceDir}}\\{verifier.NOTICES_SOURCE.name}"; DestDir: "{{app}}"', installer)

    def test_archive_rejects_path_escape_and_bundled_runtime(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            slipped = Path(directory) / "slipped.zip"
            with zipfile.ZipFile(slipped, "w") as archive:
                archive.writestr("../Sci-Station.exe", b"nope")
            with zipfile.ZipFile(slipped) as archive:
                with self.assertRaises(verifier.PackageRejected):
                    verifier.zip_members(archive)
            bundled = Path(directory) / "bundled.zip"
            with zipfile.ZipFile(bundled, "w") as archive:
                archive.writestr("Sci-Station/EBWebView/msedgewebview2.exe", b"runtime")
            with zipfile.ZipFile(bundled) as archive:
                with self.assertRaisesRegex(verifier.PackageRejected, "Evergreen"):
                    verifier.zip_members(archive)

    def test_synthetic_package_matches_the_release_identity(self) -> None:
        identity = verifier.read_identity(ROOT)
        blob = good_payload()
        document = verifier.metadata_document(identity, blob)
        with tempfile.TemporaryDirectory() as directory:
            archive_path = Path(directory) / verifier.archive_name(identity)
            def write_archive(notices: bytes | None) -> None:
                with zipfile.ZipFile(archive_path, "w") as archive:
                    archive.writestr("Sci-Station/Sci-Station.exe", blob)
                    archive.writestr("Sci-Station/release-metadata.json", json.dumps(document))
                    if notices is not None:
                        archive.writestr(verifier.NOTICES_ENTRY, notices)
                verifier.write_checksum(archive_path)

            write_archive(None)
            with self.assertRaisesRegex(verifier.PackageRejected, "THIRD-PARTY-NOTICES.txt"):
                verifier.verify_zip(archive_path, ROOT, check_buildinfo=False)
            write_archive(b"corrupt notices")
            with self.assertRaisesRegex(verifier.PackageRejected, "notices do not match"):
                verifier.verify_zip(archive_path, ROOT, check_buildinfo=False)
            write_archive(verifier.read_notices(ROOT))
            verifier.verify_zip(archive_path, ROOT, check_buildinfo=False)
            archive_path.with_name(archive_path.name + ".sha256").write_bytes(
                hashlib.sha256(b"other").hexdigest().encode() + b"  " + archive_path.name.encode() + b"\n"
            )
            with self.assertRaises(verifier.PackageRejected):
                verifier.verify_zip(archive_path, ROOT, check_buildinfo=False)

    def test_opt_in_windows_build_meets_the_gui_contract(self) -> None:
        if os.environ.get("SCI_STATION_WINDOWS_STUB_CHECK") != "1":
            self.skipTest("set SCI_STATION_WINDOWS_STUB_CHECK=1 to cross-compile the Windows GUI")
        go = os.environ.get("GO", "go")
        identity = verifier.read_identity(ROOT)
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "Sci-Station.exe"
            result = subprocess.run(
                [
                    go, "build", "-mod=readonly", "-tags", "production", "-trimpath", "-buildvcs=false",
                    "-ldflags=" + verifier.ldflags(identity), "-o", str(executable), "./cmd/sci-station",
                ],
                cwd=ROOT,
                check=False,
                capture_output=True,
                text=True,
                env=dict(os.environ, GOWORK="off", GOOS="windows", GOARCH="amd64", CGO_ENABLED="0"),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            verifier.assert_desktop_executable(executable.read_bytes())
            archive = verifier.assemble(ROOT, executable, Path(directory) / "package")
            extracted = verifier.extract(archive, ROOT, Path(directory) / "extracted")
            self.assertEqual(extracted.read_bytes(), executable.read_bytes())
            self.assertEqual(
                extracted.with_name(verifier.NOTICES_SOURCE.name).read_bytes(), verifier.read_notices(ROOT)
            )


if __name__ == "__main__":
    unittest.main()
