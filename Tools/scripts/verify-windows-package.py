#!/usr/bin/env python3
"""Assemble and verify the unsigned Windows 11 x64 desktop package.

The portable ZIP is the release asset. Sci-Station.exe is a native GUI
program (no console subsystem) built from go.mod, VERSION, and BUILD_NUMBER.
It must link the Wails Evergreen WebView2 loader and must not carry a fixed
WebView2 runtime. A windows-2025 runner is Windows Server; this metadata
must not describe that runner as a Windows 11 client test.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import struct
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
CLIENT_TEST_CLAIM = (
    "The package targets Windows 11 x64. A windows-2025 runner is Windows Server "
    "and is not a Windows 11 client test."
)
WEBVIEW_MARKERS = (
    b"CreateWebViewEnvironmentWithOptionsInternal",
    b"EmbeddedBrowserWebView.dll",
)
STUB_MARKER = b"native desktop is unavailable"
GUI_SUBSYSTEM = 2
NOTICES_SOURCE = Path("packaging/windows/THIRD-PARTY-NOTICES.txt")
NOTICES_ENTRY = f"Sci-Station/{NOTICES_SOURCE.name}"
MAGPIE_LICENSE_SOURCE = Path("packaging/magpie/LICENSE")
ZIP_ENTRIES = {
    "Sci-Station/Sci-Station.exe",
    "Sci-Station/release-metadata.json",
    NOTICES_ENTRY,
}
VERSION_PATTERN = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-beta)?")


class PackageRejected(Exception):
    """The Windows package does not match the release contract."""


def read_identity(root: Path) -> dict[str, str]:
    version = (root / "VERSION").read_text(encoding="utf-8").removesuffix("\n")
    build = (root / "BUILD_NUMBER").read_text(encoding="utf-8").removesuffix("\n")
    if not VERSION_PATTERN.fullmatch(version):
        raise PackageRejected("VERSION must be MAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH-beta")
    if not re.fullmatch(r"[1-9][0-9]*", build):
        raise PackageRejected("BUILD_NUMBER must be a positive decimal integer")
    go_mod = (root / "go.mod").read_text(encoding="utf-8")
    module = re.search(r"^module[ \t]+(\S+)[ \t]*$", go_mod, re.M)
    go_line = re.search(r"^go[ \t]+(\d+\.\d+(?:\.\d+)?)[ \t]*$", go_mod, re.M)
    if module is None or go_line is None:
        raise PackageRejected("go.mod must declare a module path and a Go version")
    return {
        "version": version,
        "build_number": build,
        "go_module": module.group(1),
        "go_version": go_line.group(1),
        "build_id": f"Sci-Station/{version}+{build}",
    }


def ldflags(identity: dict[str, str]) -> str:
    # -H windowsgui selects the Windows GUI subsystem so the process has no console window.
    return f"-s -w -H windowsgui -buildid={identity['build_id']}"


def archive_name(identity: dict[str, str]) -> str:
    return f"Sci-Station-{identity['version']}-{identity['build_number']}-windows-amd64.zip"


def metadata_document(identity: dict[str, str], executable: bytes) -> dict[str, str]:
    return {
        "name": "Sci-Station",
        "version": identity["version"],
        "build_number": identity["build_number"],
        "build_id": identity["build_id"],
        "go_module": identity["go_module"],
        "go_version": identity["go_version"],
        "target_os": "windows",
        "target_arch": "amd64",
        "target_client": "Windows 11 x64",
        "gui": "wails-v3",
        "webview": "evergreen-webview2",
        "signing": "unsigned",
        "subsystem": "windows-gui",
        "executable": "Sci-Station/Sci-Station.exe",
        "executable_sha256": hashlib.sha256(executable).hexdigest(),
        "client_test_claim": CLIENT_TEST_CLAIM,
    }


def checksum_text(artifact: Path) -> str:
    digest = hashlib.sha256(artifact.read_bytes()).hexdigest()
    return f"{digest}  {artifact.name}\n"


def write_checksum(artifact: Path) -> Path:
    sidecar = Path(str(artifact) + ".sha256")
    sidecar.write_bytes(checksum_text(artifact).encode("ascii"))
    return sidecar


def verify_checksum(artifact: Path) -> None:
    sidecar = Path(str(artifact) + ".sha256")
    if not sidecar.is_file():
        raise PackageRejected(f"Missing SHA-256 sidecar for {artifact.name}")
    actual = sidecar.read_bytes()
    expected = checksum_text(artifact).encode("ascii")
    if actual != expected:
        raise PackageRejected(f"SHA-256 sidecar does not match {artifact.name}")


def pe_subsystem(blob: bytes) -> tuple[int, int]:
    if len(blob) < 0x40 or blob[:2] != b"MZ":
        raise PackageRejected("Executable is not a PE image")
    e_lfanew = struct.unpack_from("<I", blob, 0x3C)[0]
    if e_lfanew <= 0 or e_lfanew + 24 + 70 > len(blob):
        raise PackageRejected("Executable PE header is truncated")
    if blob[e_lfanew:e_lfanew + 4] != b"PE\0\0":
        raise PackageRejected("Executable is not a PE image")
    machine = struct.unpack_from("<H", blob, e_lfanew + 4)[0]
    magic = struct.unpack_from("<H", blob, e_lfanew + 24)[0]
    subsystem = struct.unpack_from("<H", blob, e_lfanew + 24 + 68)[0]
    if machine != 0x8664 or magic != 0x20B:
        raise PackageRejected("Executable must be a 64-bit PE32+ image")
    return machine, subsystem


def assert_desktop_executable(blob: bytes) -> None:
    _machine, subsystem = pe_subsystem(blob)
    if subsystem != GUI_SUBSYSTEM:
        raise PackageRejected(
            "Executable must use the Windows GUI subsystem so it does not open a console window"
        )
    if STUB_MARKER in blob:
        raise PackageRejected(
            "Executable is the headless desktop stub. The Windows package requires the Wails GUI host."
        )
    missing = [marker.decode() for marker in WEBVIEW_MARKERS if marker not in blob]
    if missing:
        raise PackageRejected(
            "Executable does not link the Wails Evergreen WebView2 loader (missing "
            + ", ".join(missing)
            + "). An empty WebView2 browser path selects the installed Evergreen runtime."
        )


def assert_module_notices(buildinfo: str, notices: bytes) -> None:
    dependencies = set(re.findall(r"^\tdep\t(\S+)[\t ]", buildinfo, re.M))
    listed = set(re.findall(rb"^Go module: (\S+)[\t ]", notices, re.M))
    missing = dependencies - {module.decode("ascii") for module in listed}
    if missing:
        raise PackageRejected("Windows notices are missing linked Go modules: " + ", ".join(sorted(missing)))


def read_notices(root: Path) -> bytes:
    notices = (root / NOTICES_SOURCE).read_bytes()
    normalized = notices.replace(b"\r\n", b"\n")
    license_text = (root / "LICENSE").read_bytes().replace(b"\r\n", b"\n").strip()
    magpie_license = (root / MAGPIE_LICENSE_SOURCE).read_bytes().replace(b"\r\n", b"\n").strip()
    if (
        not license_text
        or license_text not in normalized
        or not magpie_license
        or magpie_license not in license_text
        or magpie_license not in normalized
        or b"Go standard library / LICENSE\n" not in normalized
    ):
        raise PackageRejected("Windows notices must contain the Sci-Station, Magpie and Go licenses")
    return notices


def assert_buildinfo(executable: Path, identity: dict[str, str], notices: bytes) -> None:
    result = subprocess.run(
        ["go", "version", "-m", str(executable)],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise PackageRejected(result.stderr.strip() or "go version -m failed")
    info = result.stdout
    expected = (
        f"path\t{identity['go_module']}/cmd/sci-station",
        f"mod\t{identity['go_module']}\t",
        "build\tGOOS=windows",
        "build\tGOARCH=amd64",
    )
    missing = [item for item in expected if item not in info]
    compiler = re.search(r": go(\d+)\.(\d+)(?:\.(\d+))?\s*$", info.splitlines()[0]) if info else None
    minimum = tuple(map(int, identity["go_version"].split(".")))
    if not compiler or tuple(int(part or 0) for part in compiler.groups()) < minimum:
        missing.append("Go version required by go.mod")
    # Go omits linker flags from build settings for trimpath builds. The actual
    # linker build ID is in the executable, and the GUI flag is in its PE header.
    marker = b'\xff Go build ID: "' + identity["build_id"].encode("ascii") + b'"\n \xff'
    if marker not in executable.read_bytes():
        missing.append(identity["build_id"])
    if missing:
        raise PackageRejected("Build info does not match the release: " + ", ".join(missing))
    assert_module_notices(info, notices)


def assert_metadata(document: object, identity: dict[str, str], executable: bytes) -> None:
    expected = metadata_document(identity, executable)
    if document != expected:
        raise PackageRejected("release-metadata.json does not match VERSION, BUILD_NUMBER, and go.mod")


def zip_members(archive: zipfile.ZipFile) -> set[str]:
    names: set[str] = set()
    for info in archive.infolist():
        name = info.filename
        if "\\" in name:
            raise PackageRejected(f"Archive entry must use zip path separators: {name}")
        if name.startswith("/") or re.match(r"^[A-Za-z]:", name):
            raise PackageRejected(f"Archive entry has an absolute path: {info.filename}")
        directory = name.endswith("/") or info.is_dir()
        parts = name[:-1].split("/") if directory else name.split("/")
        if not parts or any(part in ("", ".", "..") for part in parts):
            raise PackageRejected(f"Archive entry escapes the package root: {info.filename}")
        lowered = name.lower()
        if "ebwebview" in lowered or lowered.endswith("msedgewebview2.exe"):
            raise PackageRejected("The package must use Evergreen WebView2, not a bundled fixed runtime")
        if directory:
            continue
        names.add(name)
    return names


def assert_zip_members(archive: zipfile.ZipFile) -> None:
    names = zip_members(archive)
    if names != ZIP_ENTRIES:
        raise PackageRejected(
            "Unexpected Windows ZIP contents. Expected: " + ", ".join(sorted(ZIP_ENTRIES))
        )


def verify_zip(artifact: Path, root: Path, *, check_buildinfo: bool = True) -> None:
    verify_checksum(artifact)
    identity = read_identity(root)
    notices = read_notices(root)
    if artifact.name != archive_name(identity):
        raise PackageRejected(f"Unexpected archive name {artifact.name}")
    with zipfile.ZipFile(artifact) as archive:
        assert_zip_members(archive)
        executable = archive.read("Sci-Station/Sci-Station.exe")
        document = json.loads(archive.read("Sci-Station/release-metadata.json"))
        if archive.read(NOTICES_ENTRY) != notices:
            raise PackageRejected("Windows ZIP notices do not match the checked-in notice file")
    assert_metadata(document, identity, executable)
    assert_desktop_executable(executable)
    if check_buildinfo:
        with tempfile.TemporaryDirectory() as directory:
            extracted = Path(directory) / "Sci-Station.exe"
            extracted.write_bytes(executable)
            assert_buildinfo(extracted, identity, notices)


def assemble(root: Path, executable: Path, dest: Path) -> Path:
    identity = read_identity(root)
    notices = read_notices(root)
    blob = executable.read_bytes()
    assert_desktop_executable(blob)
    assert_buildinfo(executable, identity, notices)
    dest.mkdir(parents=True, exist_ok=True)
    archive_path = dest / archive_name(identity)
    payload = {
        "Sci-Station/Sci-Station.exe": blob,
        NOTICES_ENTRY: notices,
        "Sci-Station/release-metadata.json": (
            json.dumps(metadata_document(identity, blob), indent=2, sort_keys=True) + "\n"
        ).encode("utf-8"),
    }
    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name in sorted(payload):
            info = zipfile.ZipInfo(filename=name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, payload[name])
    write_checksum(archive_path)
    verify_zip(archive_path, root)
    return archive_path


def extract(archive_path: Path, root: Path, dest: Path) -> Path:
    verify_zip(archive_path, root)
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive_path) as archive:
        assert_zip_members(archive)
        for name in sorted(ZIP_ENTRIES):
            target = dest.joinpath(*name.split("/"))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(name))
    executable = dest / "Sci-Station" / "Sci-Station.exe"
    if not executable.is_file():
        raise PackageRejected("Extracted package has no Sci-Station.exe")
    extracted_notices = dest / "Sci-Station" / NOTICES_SOURCE.name
    if not extracted_notices.is_file() or extracted_notices.read_bytes() != read_notices(root):
        raise PackageRejected("Extracted Windows notices do not match the pinned license text")
    return executable


def print_build(root: Path) -> None:
    identity = read_identity(root)
    fields = {
        "VERSION": identity["version"],
        "BUILD_NUMBER": identity["build_number"],
        "BUILD_ID": identity["build_id"],
        "LDFLAGS": ldflags(identity),
        "ARCHIVE_NAME": archive_name(identity),
        "GO_MODULE": identity["go_module"],
        "GO_VERSION": identity["go_version"],
        "BUNDLE_VERSION": identity["version"].removesuffix("-beta"),
    }
    for key, value in fields.items():
        print(f"{key}={value}")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("print-build")

    assemble_cmd = sub.add_parser("assemble")
    assemble_cmd.add_argument("--exe", type=Path, required=True)
    assemble_cmd.add_argument("--dest", type=Path, required=True)

    verify_cmd = sub.add_parser("verify")
    verify_cmd.add_argument("artifact", type=Path)

    checksum_cmd = sub.add_parser("checksum")
    checksum_cmd.add_argument("artifact", type=Path)

    extract_cmd = sub.add_parser("extract")
    extract_cmd.add_argument("--dest", type=Path, required=True)
    extract_cmd.add_argument("artifact", type=Path)

    args = parser.parse_args(argv)
    try:
        if args.command == "print-build":
            print_build(args.root)
        elif args.command == "assemble":
            archive_path = assemble(args.root, args.exe, args.dest)
            print(f"zip_path={archive_path}")
            print(f"zip_checksum_path={archive_path}.sha256")
        elif args.command == "verify":
            verify_zip(args.artifact, args.root)
            print(f"verified={args.artifact}")
        elif args.command == "checksum":
            sidecar = write_checksum(args.artifact)
            print(f"checksum_path={sidecar}")
        else:
            executable = extract(args.artifact, args.root, args.dest)
            print(f"exe_path={executable}")
    except (OSError, PackageRejected, json.JSONDecodeError, zipfile.BadZipFile) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
