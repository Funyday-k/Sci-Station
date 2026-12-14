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
import zlib
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[2]


def load_script(name: str):
    path = ROOT / "Tools/scripts" / name
    spec = importlib.util.spec_from_file_location(name.removesuffix(".py").replace("-", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


verifier = load_script("verify-windows-package.py")
syso_gen = load_script("generate-windows-syso.py")


def pe32plus(subsystem: int, payload: bytes = b"") -> bytes:
    dos = bytearray(128)
    dos[0:2] = b"MZ"
    struct.pack_into("<I", dos, 0x3C, 128)
    coff = struct.pack("<HHIIIHH", 0x8664, 0, 0, 0, 0, 240, 0x22)
    optional = bytearray(240)
    struct.pack_into("<H", optional, 0, 0x20B)
    struct.pack_into("<H", optional, 68, subsystem)
    return bytes(dos) + b"PE\0\0" + coff + bytes(optional) + payload


def pe32plus_with_rsrc(subsystem: int, rsrc_bytes: bytes, reloc_offsets: list[int]) -> bytes:
    """Assemble a minimal PE32+ image containing a linked .rsrc section for unit tests."""
    dos = bytearray(128)
    dos[0:2] = b"MZ"
    struct.pack_into("<I", dos, 0x3C, 128)
    rsrc_rva = 0x1000
    rsrc_raw_ptr = 0x200
    patched = bytearray(rsrc_bytes)
    for reloc_off in reloc_offsets:
        rel_data = struct.unpack_from("<I", patched, reloc_off)[0]
        struct.pack_into("<I", patched, reloc_off, rsrc_rva + rel_data)
    coff = struct.pack("<HHIIIHH", 0x8664, 1, 0, 0, 0, 240, 0x22)
    optional = bytearray(240)
    struct.pack_into("<H", optional, 0, 0x20B)
    struct.pack_into("<H", optional, 68, subsystem)
    struct.pack_into("<I", optional, 108, 16)  # NumberOfRvaAndSizes
    struct.pack_into("<II", optional, 128, rsrc_rva, len(patched))
    section = struct.pack(
        "<8sIIIIIIHHI",
        b".rsrc\x00\x00\x00",
        len(patched),
        rsrc_rva,
        len(patched),
        rsrc_raw_ptr,
        0,
        0,
        0,
        0,
        0x40000040,
    )
    header = bytes(dos) + b"PE\0\0" + coff + bytes(optional) + section
    assert len(header) <= rsrc_raw_ptr
    return header + b"\x00" * (rsrc_raw_ptr - len(header)) + bytes(patched)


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
        pinned_magpie_license = (ROOT / verifier.MAGPIE_LICENSE_SOURCE).read_bytes()
        self.assertIn(pinned_magpie_license, (ROOT / "LICENSE").read_bytes())
        self.assertIn(pinned_magpie_license, notices)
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

    def test_macos_app_copies_the_complete_license_before_signing_and_checks_it(self) -> None:
        build = (ROOT / "packaging/macos/build.sh").read_text(encoding="utf-8")
        verify = (ROOT / "packaging/macos/verify.sh").read_text(encoding="utf-8")
        self.assertIn('LICENSE "$CONTENTS/Resources/LICENSE.txt"', build)
        self.assertLess(build.index('LICENSE "$CONTENTS/Resources/LICENSE.txt"'), build.index('/usr/bin/codesign'))
        self.assertIn('cmp "$ROOT/../LICENSE" "$APP/Contents/Resources/LICENSE.txt"', verify)
        self.assertIn('packaging/magpie/LICENSE', verify)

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

    def test_extraction_writes_the_exact_verified_notice_file(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            archive = base / "fixture.zip"
            with zipfile.ZipFile(archive, "w") as package:
                package.writestr("Sci-Station/Sci-Station.exe", good_payload())
                package.writestr("Sci-Station/release-metadata.json", "{}")
                package.writestr(verifier.NOTICES_ENTRY, verifier.read_notices(ROOT))
            destination = base / "out"
            with mock.patch.object(verifier, "verify_zip"):
                verifier.extract(archive, ROOT, destination)
            extracted = destination / "Sci-Station" / verifier.NOTICES_SOURCE.name
            self.assertEqual(extracted.read_bytes(), verifier.read_notices(ROOT))

    def test_windows_syso_generation_is_deterministic_and_verifies_resources(self) -> None:
        identity = verifier.read_identity(ROOT)
        first = syso_gen.generate_syso_bytes(ROOT)
        second = syso_gen.generate_syso_bytes(ROOT)
        self.assertEqual(first, second)
        # COFF header must target amd64 with zero timestamp for reproducible builds.
        machine, sections, timestamp, _symtab, num_syms, opt_size, _chars = struct.unpack_from("<HHIIIHH", first, 0)
        self.assertEqual(machine, 0x8664)
        self.assertEqual(sections, 1)
        self.assertEqual(timestamp, 0)
        self.assertEqual(num_syms, 1)
        self.assertEqual(opt_size, 0)

        # Extract the generated .rsrc section and verify it through the PE resource verifier.
        raw_size, raw_ptr, reloc_ptr, _ln, num_relocs = struct.unpack_from("<IIIIH", first, 20 + 16)
        self.assertEqual(num_relocs, 4)
        rsrc_bytes = first[raw_ptr:raw_ptr + raw_size]
        reloc_offsets = [
            struct.unpack_from("<I", first, reloc_ptr + idx * 10)[0]
            for idx in range(num_relocs)
        ]
        pe = pe32plus_with_rsrc(verifier.GUI_SUBSYSTEM, rsrc_bytes, reloc_offsets)
        verifier.assert_windows_resources(pe, identity)

        # Reject missing .rsrc section and mismatched version identity.
        with self.assertRaisesRegex(verifier.PackageRejected, "resource"):
            verifier.assert_windows_resources(good_payload(), identity)
        wrong_identity = dict(identity, build_number="999")
        with self.assertRaisesRegex(verifier.PackageRejected, "VS_FIXEDFILEINFO"):
            verifier.assert_windows_resources(pe, wrong_identity)

        # Reject malformed resources structurally (manifest XML, version wLength,
        # missing ProductName key, truncated icon group, and corrupt PNG payload).
        base_resources = {
            syso_gen.RT_ICON: {1: {0x0409: (ROOT / syso_gen.DEFAULT_ICON).read_bytes()}},
            syso_gen.RT_GROUP_ICON: {
                3: {0x0409: syso_gen.build_group_icon_payload((ROOT / syso_gen.DEFAULT_ICON).read_bytes())}
            },
            syso_gen.RT_VERSION: {
                1: {0x0409: syso_gen.build_version_info_payload(identity["version"], identity["build_number"])}
            },
            syso_gen.RT_MANIFEST: {
                1: {0x0409: syso_gen.build_manifest_payload(identity["version"], identity["build_number"])}
            },
        }

        def build_mutated_pe(mutator) -> bytes:
            res = {t: {i: dict(langs) for i, langs in ids.items()} for t, ids in base_resources.items()}
            mutator(res)
            sec, rels = syso_gen.build_rsrc_section(res)
            return pe32plus_with_rsrc(verifier.GUI_SUBSYSTEM, sec, rels)

        # 1. Malformed manifest XML
        bad_xml = build_mutated_pe(
            lambda r: r[syso_gen.RT_MANIFEST][1].__setitem__(0x0409, b"<assembly>PerMonitorV2 level=\"asInvoker\" {8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}")
        )
        with self.assertRaisesRegex(verifier.PackageRejected, "XML"):
            verifier.assert_windows_resources(bad_xml, identity)

        # 2. Invalid VS_VERSION_INFO wLength
        def corrupt_wlength(r):
            vb = bytearray(r[syso_gen.RT_VERSION][1][0x0409])
            struct.pack_into("<H", vb, 0, len(vb) + 40)
            r[syso_gen.RT_VERSION][1][0x0409] = bytes(vb)

        with self.assertRaisesRegex(verifier.PackageRejected, "wLength"):
            verifier.assert_windows_resources(build_mutated_pe(corrupt_wlength), identity)

        # 3. Missing ProductName key in StringFileInfo
        def rename_product_key(r):
            vb = r[syso_gen.RT_VERSION][1][0x0409]
            replaced = vb.replace("ProductName\x00".encode("utf-16le"), "ProductXXXX\x00".encode("utf-16le"))
            self.assertNotEqual(replaced, vb)
            r[syso_gen.RT_VERSION][1][0x0409] = replaced

        with self.assertRaisesRegex(verifier.PackageRejected, "ProductName"):
            verifier.assert_windows_resources(build_mutated_pe(rename_product_key), identity)

        # 4. Truncated RT_GROUP_ICON
        bad_group = build_mutated_pe(
            lambda r: r[syso_gen.RT_GROUP_ICON][3].__setitem__(0x0409, r[syso_gen.RT_GROUP_ICON][3][0x0409][:-2])
        )
        with self.assertRaisesRegex(verifier.PackageRejected, "RT_GROUP_ICON"):
            verifier.assert_windows_resources(bad_group, identity)

        # 5. Corrupt PNG icon CRC
        def corrupt_png_crc(r):
            png = bytearray(r[syso_gen.RT_ICON][1][0x0409])
            png[20] ^= 0xFF
            r[syso_gen.RT_ICON][1][0x0409] = bytes(png)

        with self.assertRaisesRegex(verifier.PackageRejected, "CRC"):
            verifier.assert_windows_resources(build_mutated_pe(corrupt_png_crc), identity)

        # 6. PNG missing all IDAT chunks (valid IHDR + IEND CRCs, unloadable by Windows)
        def strip_png_idat(r):
            png = r[syso_gen.RT_ICON][1][0x0409]
            kept = bytearray(png[:8])
            off = 8
            while off < len(png):
                clen, ctype = struct.unpack_from(">I4s", png, off)
                chunk = png[off:off + 12 + clen]
                if ctype != b"IDAT":
                    kept.extend(chunk)
                off += 12 + clen
            stripped = bytes(kept)
            r[syso_gen.RT_ICON][1][0x0409] = stripped
            r[syso_gen.RT_GROUP_ICON][3][0x0409] = syso_gen.build_group_icon_payload(stripped)

        with self.assertRaisesRegex(verifier.PackageRejected, "IDAT"):
            verifier.assert_windows_resources(build_mutated_pe(strip_png_idat), identity)

        # 7. Invalid VS_FIXEDFILEINFO dwFileType
        def corrupt_filetype(r):
            vb = bytearray(r[syso_gen.RT_VERSION][1][0x0409])
            sig = struct.pack("<I", 0xFEEF04BD)
            pos = vb.index(sig)
            struct.pack_into("<I", vb, pos + 36, 0x00000002)  # VFT_DLL instead of VFT_APP
            r[syso_gen.RT_VERSION][1][0x0409] = bytes(vb)

        with self.assertRaisesRegex(verifier.PackageRejected, "VS_FIXEDFILEINFO"):
            verifier.assert_windows_resources(build_mutated_pe(corrupt_filetype), identity)

        # 8. dpiAwareness placed under wrong parent element
        def misplace_dpi(r):
            manifest = r[syso_gen.RT_MANIFEST][1][0x0409].decode("utf-8")
            broken = manifest.replace(
                "<windowsSettings>", "<otherSettings>"
            ).replace(
                "</windowsSettings>", "</otherSettings>"
            )
            r[syso_gen.RT_MANIFEST][1][0x0409] = broken.encode("utf-8")

        with self.assertRaisesRegex(verifier.PackageRejected, "PerMonitorV2"):
            verifier.assert_windows_resources(build_mutated_pe(misplace_dpi), identity)

        # 9. Truncated Adam7 interlaced PNG must be rejected
        def make_truncated_interlaced_png(r):
            def png_chunk(ctype: bytes, data: bytes) -> bytes:
                crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
                return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

            ihdr = struct.pack(">IIBBBBB", 32, 32, 8, 6, 0, 0, 1)  # 32x32 RGBA Adam7 interlaced
            idat = zlib.compress(b"\x00")  # 1 byte instead of full Adam7 passes
            trunc_png = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")
            r[syso_gen.RT_ICON][1][0x0409] = trunc_png
            r[syso_gen.RT_GROUP_ICON][3][0x0409] = syso_gen.build_group_icon_payload(trunc_png)

        with self.assertRaisesRegex(verifier.PackageRejected, "decompressed image size"):
            verifier.assert_windows_resources(build_mutated_pe(make_truncated_interlaced_png), identity)

        # Exclusive generation must refuse to overwrite an existing file and must clean up
        # if writing fails after exclusive creation.
        with tempfile.TemporaryDirectory() as tmp:
            existing = Path(tmp) / "existing.syso"
            existing.write_bytes(b"keep-me")
            rc = syso_gen.main(["--root", str(ROOT), "--output", str(existing), "--exclusive"])
            self.assertNotEqual(rc, 0)
            self.assertEqual(existing.read_bytes(), b"keep-me")

            partial = Path(tmp) / "partial.syso"
            real_fdopen = os.fdopen

            class FailingWriter:
                def __init__(self, inner):
                    self._inner = inner

                def __enter__(self):
                    return self

                def __exit__(self, *exc):
                    self._inner.close()
                    return False

                def write(self, data):
                    self._inner.write(data[:8])
                    raise OSError("simulated disk full")

            def failing_fdopen(fd, mode="r", *args, **kwargs):
                handle = real_fdopen(fd, mode, *args, **kwargs)
                if mode == "wb":
                    return FailingWriter(handle)
                return handle

            with mock.patch.object(os, "fdopen", failing_fdopen):
                rc = syso_gen.main(["--root", str(ROOT), "--output", str(partial), "--exclusive"])
            self.assertNotEqual(rc, 0)
            self.assertFalse(partial.exists(), "failed exclusive write left a partial .syso file behind")
            self.assertEqual([p.name for p in Path(tmp).iterdir()], ["existing.syso"])
            rc = syso_gen.main(["--root", str(ROOT), "--output", str(partial), "--exclusive"])
            self.assertEqual(rc, 0)
            self.assertTrue(partial.is_file())

        # Reject invalid version strings and oversized PNG dimensions.
        with self.assertRaises(syso_gen.ResourceGenerationError):
            syso_gen.parse_version_tuple("0.1.0-rc1", "1")
        with self.assertRaises(syso_gen.ResourceGenerationError):
            syso_gen.parse_version_tuple("0.1.0", "70000")
        bad_png = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", 512, 512) + b"\x00" * 16
        with self.assertRaises(syso_gen.ResourceGenerationError):
            syso_gen.read_png_dimensions(bad_png)

        # Release script must use per-run work dirs, destination + repo locks, exclusive .syso creation, -Force scan, and finally cleanup.
        script = (ROOT / "Tools/scripts/package-windows-release.ps1").read_text(encoding="utf-8")
        self.assertIn("generate-windows-syso.py", script)
        self.assertIn("--exclusive", script)
        self.assertIn("-Filter '*.syso' -Force", script)
        self.assertIn("build-$runId", script)
        self.assertIn(".package-publish.lock", script)
        self.assertIn("Open-SciStationExclusiveLock", script)
        self.assertIn("verify-resources", script)
        self.assertIn("FileShare]::None", script)
        self.assertIn("$createdSyso", script)
        self.assertIn("finally", script)

    def test_windows_package_builds_and_exercises_both_interfaces(self) -> None:
        package = (ROOT / "Tools/scripts/package-windows-release.ps1").read_text(encoding="utf-8")
        manager = json.loads((ROOT / "frontend/package.json").read_text(encoding="utf-8"))["packageManager"]
        self.assertIn(manager, package)
        self.assertIn("--dir frontend install --frozen-lockfile", package)
        self.assertIn("--dir frontend run build", package)
        locked = package.index("$lockStream = Open-SciStationExclusiveLock -Path $lockPath")
        frontend = package.index("Build-SciStationFrontend -Repository $Root")
        self.assertLess(locked, frontend)
        self.assertLess(frontend, package.index("Build-SciStationWindowsExe $primary"))

        smoke = (ROOT / "tests/windows/navigation-smoke.ps1").read_text(encoding="utf-8")
        self.assertIn("Environment.Remove('SCI_STATION_MODERN_UI')", smoke)
        self.assertIn("Environment['SCI_STATION_MODERN_UI'] = '0'", smoke)
        self.assertIn("Start-PackagedWindow -WindowDataDir $modernDataDir -WindowRegistry $modernRegistry\n", smoke)
        self.assertIn("Start-PackagedWindow -WindowDataDir $dataDir -WindowRegistry $registry -Classic", smoke)
        self.assertIn("Start-PackagedWindow -WindowDataDir $evidenceDataDir -WindowRegistry $evidenceRegistry -Classic", smoke)
        for route in ("/research?view=library", "/research?view=papers"):
            self.assertIn(f"'{route}'", smoke)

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
            payload = executable.read_bytes()
            verifier.assert_desktop_executable(payload)
            # A source-only Go checkout is supported. When Vite has run, the
            # Windows binary must include its actual entry page and script.
            app = ROOT / "web/app"
            if (app / "index.html").is_file():
                entry = json.loads((app / "manifest.json").read_text(encoding="utf-8"))["index.html"]["file"]
                for asset in (app / "index.html", app / entry):
                    self.assertTrue(asset.read_bytes() in payload, f"Windows binary omitted {asset.name}")
            archive = verifier.assemble(ROOT, executable, Path(directory) / "package")
            extracted = verifier.extract(archive, ROOT, Path(directory) / "extracted")
            self.assertEqual(extracted.read_bytes(), executable.read_bytes())
            self.assertEqual(
                extracted.with_name(verifier.NOTICES_SOURCE.name).read_bytes(), verifier.read_notices(ROOT)
            )

    def test_root_license_and_windows_notice_reject_missing_or_changed_magpie_text(self) -> None:
        pinned = (ROOT / verifier.MAGPIE_LICENSE_SOURCE).read_bytes()
        self.assertIn(b"THE SOFTWARE IS PROVIDED \"AS IS\"", pinned)
        self.assertIn(b"AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM", pinned)
        notices = verifier.read_notices(ROOT)
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory)
            (fixture / verifier.NOTICES_SOURCE).parent.mkdir(parents=True)
            (fixture / "LICENSE").write_bytes((ROOT / "LICENSE").read_bytes())
            (fixture / verifier.MAGPIE_LICENSE_SOURCE).parent.mkdir(parents=True)
            (fixture / verifier.MAGPIE_LICENSE_SOURCE).write_bytes(pinned)
            (fixture / verifier.NOTICES_SOURCE).write_bytes(notices.replace(pinned, b"", 1))
            with self.assertRaisesRegex(verifier.PackageRejected, "Windows notices"):
                verifier.read_notices(fixture)
            (fixture / verifier.NOTICES_SOURCE).write_bytes(notices)
            (fixture / "LICENSE").write_bytes((ROOT / "LICENSE").read_bytes().replace(pinned, b"edited", 1))
            with self.assertRaisesRegex(verifier.PackageRejected, "Windows notices"):
                verifier.read_notices(fixture)


if __name__ == "__main__":
    unittest.main()
