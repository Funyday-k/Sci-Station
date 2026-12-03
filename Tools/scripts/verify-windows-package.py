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
import os
import re
import struct
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
import zlib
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
    fd, tmp_name = tempfile.mkstemp(prefix=f".{sidecar.name}.", suffix=".tmp", dir=str(sidecar.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(checksum_text(artifact).encode("ascii"))
        os.replace(tmp_path, sidecar)
    finally:
        try:
            tmp_path.unlink()
        except OSError:
            pass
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


def pe_resources(blob: bytes) -> dict[tuple[int, int], bytes]:
    pe_subsystem(blob)
    e_lfanew = struct.unpack_from("<I", blob, 0x3C)[0]
    num_sections = struct.unpack_from("<H", blob, e_lfanew + 6)[0]
    opt_size = struct.unpack_from("<H", blob, e_lfanew + 20)[0]
    opt_off = e_lfanew + 24
    if opt_size < 136 or opt_off + opt_size + num_sections * 40 > len(blob):
        raise PackageRejected("Executable PE headers are truncated")
    num_rva_and_sizes = struct.unpack_from("<I", blob, opt_off + 108)[0]
    if num_rva_and_sizes <= 2:
        raise PackageRejected("Executable has no PE resource data directory")
    rsrc_rva, rsrc_size = struct.unpack_from("<II", blob, opt_off + 128)
    if rsrc_rva == 0 or rsrc_size == 0:
        raise PackageRejected("Executable has no embedded Windows resources (.rsrc)")

    sections: list[tuple[int, int, int, int]] = []
    sec_off = opt_off + opt_size
    for index in range(num_sections):
        off = sec_off + index * 40
        virt_size, virt_addr, raw_size, raw_ptr = struct.unpack_from("<IIII", blob, off + 8)
        sections.append((virt_addr, virt_size, raw_ptr, raw_size))

    def rva_to_offset(rva: int, length: int) -> int:
        for virt_addr, virt_size, raw_ptr, raw_size in sections:
            span = max(virt_size, raw_size)
            if virt_addr <= rva < virt_addr + span:
                delta = rva - virt_addr
                file_off = raw_ptr + delta
                if delta + length <= raw_size and file_off + length <= len(blob):
                    return file_off
                raise PackageRejected("PE resource entry extends past section bounds")
        raise PackageRejected(f"PE resource RVA 0x{rva:x} does not map to any section")

    rsrc_base = rva_to_offset(rsrc_rva, rsrc_size)
    rsrc_limit = rsrc_base + rsrc_size

    def read_dir_entries(rel_offset: int) -> list[tuple[int, int]]:
        off = rsrc_base + rel_offset
        if off + 16 > rsrc_limit:
            raise PackageRejected("PE resource directory table is truncated")
        named_count, id_count = struct.unpack_from("<HH", blob, off + 12)
        total = named_count + id_count
        if off + 16 + total * 8 > rsrc_limit:
            raise PackageRejected("PE resource directory entries are truncated")
        entries: list[tuple[int, int]] = []
        for idx in range(total):
            entry_id, data_off = struct.unpack_from("<II", blob, off + 16 + idx * 8)
            entries.append((entry_id, data_off))
        return entries

    resources: dict[tuple[int, int], bytes] = {}
    for res_type, type_off in read_dir_entries(0):
        if (type_off & 0x80000000) == 0:
            continue
        for res_id, id_off in read_dir_entries(type_off & 0x7FFFFFFF):
            if (id_off & 0x80000000) == 0:
                continue
            for _lang_id, lang_off in read_dir_entries(id_off & 0x7FFFFFFF):
                if (lang_off & 0x80000000) != 0:
                    continue
                entry_off = rsrc_base + lang_off
                if entry_off + 16 > rsrc_limit:
                    raise PackageRejected("PE resource data entry is truncated")
                data_rva, data_size = struct.unpack_from("<II", blob, entry_off)
                data_off = rva_to_offset(data_rva, data_size)
                resources.setdefault((res_type, res_id), blob[data_off:data_off + data_size])
                break
    return resources


def _validate_png_icon(blob: bytes) -> tuple[int, int]:
    if len(blob) < 33 or not blob.startswith(b"\x89PNG\r\n\x1a\n"):
        raise PackageRejected("RT_ICON resource is not a valid PNG image")
    offset = 8
    width = height = bit_depth = color_type = interlace = 0
    saw_ihdr = False
    saw_iend = False
    idat_chunks: list[bytes] = []
    while offset < len(blob):
        if offset + 12 > len(blob):
            raise PackageRejected("RT_ICON PNG chunk header is truncated")
        chunk_len, chunk_type = struct.unpack_from(">I4s", blob, offset)
        data_start = offset + 8
        data_end = data_start + chunk_len
        if data_end + 4 > len(blob):
            raise PackageRejected("RT_ICON PNG chunk payload is truncated")
        chunk_data = blob[data_start:data_end]
        expected_crc = struct.unpack_from(">I", blob, data_end)[0]
        actual_crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
        if actual_crc != expected_crc:
            raise PackageRejected(f"RT_ICON PNG chunk {chunk_type!r} CRC mismatch")
        if not saw_ihdr:
            if chunk_type != b"IHDR" or chunk_len != 13:
                raise PackageRejected("RT_ICON PNG must start with a 13-byte IHDR chunk")
            width, height, bit_depth, color_type, compression, filter_method, interlace = struct.unpack_from(
                ">IIBBBBB", chunk_data, 0
            )
            if width == 0 or height == 0 or width > 256 or height > 256:
                raise PackageRejected(f"RT_ICON PNG dimensions out of Windows icon bounds: {width}x{height}")
            if compression != 0 or filter_method != 0 or interlace not in (0, 1):
                raise PackageRejected("RT_ICON PNG IHDR parameters are invalid")
            saw_ihdr = True
        elif chunk_type == b"IDAT":
            idat_chunks.append(chunk_data)
        offset = data_end + 4
        if chunk_type == b"IEND":
            if chunk_len != 0 or offset != len(blob):
                raise PackageRejected("RT_ICON PNG has invalid IEND chunk or trailing bytes")
            saw_iend = True
            break
    if not saw_ihdr or not saw_iend or not idat_chunks:
        raise PackageRejected("RT_ICON PNG is incomplete or missing IDAT image data")
    try:
        raw_image = zlib.decompress(b"".join(idat_chunks))
    except zlib.error as err:
        raise PackageRejected("RT_ICON PNG IDAT zlib stream is invalid") from err
    channels_by_color = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
    channels = channels_by_color.get(color_type)
    if channels is None or bit_depth not in (1, 2, 4, 8, 16):
        raise PackageRejected("RT_ICON PNG color type or bit depth is unsupported")
    if interlace == 0:
        row_bytes = (width * channels * bit_depth + 7) // 8
        expected_len = height * (1 + row_bytes)
    else:
        adam7_passes = (
            (0, 8, 0, 8),
            (4, 8, 0, 8),
            (0, 4, 4, 8),
            (2, 4, 0, 4),
            (0, 2, 2, 4),
            (1, 2, 0, 2),
            (0, 1, 1, 2),
        )
        expected_len = 0
        for x0, dx, y0, dy in adam7_passes:
            pw = (width - x0 + dx - 1) // dx if width > x0 else 0
            ph = (height - y0 + dy - 1) // dy if height > y0 else 0
            if pw > 0 and ph > 0:
                expected_len += ph * (1 + (pw * channels * bit_depth + 7) // 8)
    if len(raw_image) != expected_len:
        raise PackageRejected(
            f"RT_ICON PNG decompressed image size {len(raw_image)} does not match expected {expected_len}"
        )
    return width, height


def _parse_version_node(blob: bytes, offset: int, limit: int) -> tuple[str, int, int, bytes, list[tuple], int]:
    if offset + 6 > limit:
        raise PackageRejected("RT_VERSION node header is truncated")
    w_length, w_value_length, w_type = struct.unpack_from("<HHH", blob, offset)
    if w_length < 6 or offset + w_length > limit:
        raise PackageRejected("RT_VERSION node wLength is invalid")
    if w_type not in (0, 1):
        raise PackageRejected("RT_VERSION node wType is invalid")
    end = offset + w_length
    pos = offset + 6
    key_end = -1
    while pos + 2 <= end:
        if blob[pos:pos + 2] == b"\x00\x00":
            key_end = pos
            break
        pos += 2
    if key_end < 0:
        raise PackageRejected("RT_VERSION node key is missing NUL terminator")
    key = blob[offset + 6:key_end].decode("utf-16le")
    pos = key_end + 2
    value_bytes = (w_value_length * 2) if w_type == 1 else w_value_length
    if value_bytes > 0:
        pos = (pos + 3) & ~3
        if pos + value_bytes > end:
            raise PackageRejected(f"RT_VERSION node {key!r} value exceeds wLength")
        value = blob[pos:pos + value_bytes]
        pos += value_bytes
    else:
        value = b""
    children: list[tuple] = []
    pos = (pos + 3) & ~3
    while pos < end:
        child = _parse_version_node(blob, pos, end)
        children.append(child)
        pos = (child[5] + 3) & ~3
    return key, w_type, w_value_length, value, children, end


def assert_windows_resources(blob: bytes, identity: dict[str, str]) -> None:
    resources = pe_resources(blob)

    icon_blob = resources.get((3, 1))
    if not icon_blob:
        raise PackageRejected("Executable is missing PNG RT_ICON resource (ID 1)")
    png_width, png_height = _validate_png_icon(icon_blob)

    group_blob = resources.get((14, 3))
    if not group_blob or len(group_blob) < 6:
        raise PackageRejected("Executable is missing RT_GROUP_ICON resource (ID 3)")
    reserved, res_type, count = struct.unpack_from("<HHH", group_blob, 0)
    if reserved != 0 or res_type != 1 or count < 1 or len(group_blob) != 6 + count * 14:
        raise PackageRejected("RT_GROUP_ICON structure is invalid or truncated")
    matched_entry = False
    for idx in range(count):
        ew, eh, _colors, _res, planes, bit_count, entry_bytes, entry_id = struct.unpack_from(
            "<BBBBHHIH", group_blob, 6 + idx * 14
        )
        if entry_id == 1:
            if (ew or 256) != png_width or (eh or 256) != png_height:
                raise PackageRejected("RT_GROUP_ICON dimensions do not match RT_ICON PNG")
            if planes != 1 or bit_count != 32 or entry_bytes != len(icon_blob):
                raise PackageRejected("RT_GROUP_ICON ID 3 entry does not match RT_ICON ID 1 payload")
            matched_entry = True
            break
    if not matched_entry:
        raise PackageRejected("RT_GROUP_ICON ID 3 does not reference RT_ICON ID 1")

    version_blob = resources.get((16, 1))
    if not version_blob:
        raise PackageRejected("Executable is missing RT_VERSION resource (ID 1)")
    base_version = identity["version"].removesuffix("-beta")
    major, minor, patch = (int(part) for part in base_version.split("."))
    build = int(identity["build_number"])
    if any(part > 0xFFFF for part in (major, minor, patch, build)):
        raise PackageRejected("VERSION or BUILD_NUMBER component exceeds Windows 16-bit version limit")

    root_key, root_type, root_vlen, fixed_info, root_children, root_end = _parse_version_node(
        version_blob, 0, len(version_blob)
    )
    if root_key != "VS_VERSION_INFO" or root_type != 0 or root_vlen != 52 or root_end != len(version_blob):
        raise PackageRejected("RT_VERSION VS_VERSION_INFO root header is invalid")
    is_prerelease = identity["version"].endswith("-beta")
    expected_fixed = struct.pack(
        "<13I",
        0xFEEF04BD,
        0x00010000,
        (major << 16) | minor,
        (patch << 16) | build,
        (major << 16) | minor,
        (patch << 16) | build,
        0x0000003F,
        0x00000002 if is_prerelease else 0x00000000,
        0x00040004,
        0x00000001,
        0,
        0,
        0,
    )
    if fixed_info != expected_fixed:
        raise PackageRejected("RT_VERSION VS_FIXEDFILEINFO does not match VERSION and BUILD_NUMBER")

    string_values: dict[str, str] = {}
    saw_translation = False
    for child_key, _ctype, _cvlen, _cval, grand_children, _cend in root_children:
        if child_key == "StringFileInfo":
            for tbl_key, _ttype, _tvlen, _tval, entries, _tend in grand_children:
                if tbl_key.lower() != "040904b0":
                    continue
                for skey, stype, svlen, sval, _schildren, _send in entries:
                    if stype != 1 or svlen < 1 or not sval.endswith(b"\x00\x00"):
                        raise PackageRejected(f"RT_VERSION string entry {skey!r} is malformed")
                    string_values[skey] = sval[:-2].decode("utf-16le")
        elif child_key == "VarFileInfo":
            for var_key, vtype, vvlen, vval, _vchildren, _vend in grand_children:
                if var_key == "Translation" and vtype == 0 and vvlen == 4 and vval == struct.pack("<HH", 0x0409, 0x04B0):
                    saw_translation = True

    expected_strings = {
        "CompanyName": "Sci-Station",
        "FileDescription": "Sci-Station",
        "FileVersion": f"{major}.{minor}.{patch}.{build}",
        "InternalName": "Sci-Station.exe",
        "OriginalFilename": "Sci-Station.exe",
        "ProductName": "Sci-Station",
        "ProductVersion": f"{identity['version']}+{identity['build_number']}",
    }
    for key, expected_value in expected_strings.items():
        if string_values.get(key) != expected_value:
            raise PackageRejected(
                f"RT_VERSION StringFileInfo {key} mismatch: got {string_values.get(key)!r}, want {expected_value!r}"
            )
    if not saw_translation:
        raise PackageRejected("RT_VERSION VarFileInfo Translation (040904b0) is missing")

    manifest_blob = resources.get((24, 1))
    if not manifest_blob:
        raise PackageRejected("Executable is missing RT_MANIFEST resource (ID 1)")
    try:
        manifest_root = ET.fromstring(manifest_blob.decode("utf-8"))
    except (UnicodeDecodeError, ET.ParseError) as err:
        raise PackageRejected("RT_MANIFEST is not valid UTF-8 XML") from err
    asm_v1 = "{urn:schemas-microsoft-com:asm.v1}"
    asm_v3 = "{urn:schemas-microsoft-com:asm.v3}"
    compat_v1 = "{urn:schemas-microsoft-com:compatibility.v1}"
    smi_2016 = "{http://schemas.microsoft.com/SMI/2016/WindowsSettings}"
    if manifest_root.tag != f"{asm_v1}assembly" or manifest_root.attrib.get("manifestVersion") != "1.0":
        raise PackageRejected("RT_MANIFEST root assembly declaration is invalid")
    identity_elem = manifest_root.find(f"{asm_v1}assemblyIdentity")
    if (
        identity_elem is None
        or identity_elem.attrib.get("version") != f"{major}.{minor}.{patch}.{build}"
        or identity_elem.attrib.get("processorArchitecture") != "amd64"
    ):
        raise PackageRejected("RT_MANIFEST assemblyIdentity does not match release version and architecture")
    exec_level = manifest_root.find(
        f"{asm_v3}trustInfo/{asm_v3}security/{asm_v3}requestedPrivileges/{asm_v3}requestedExecutionLevel"
    )
    if exec_level is None or exec_level.attrib.get("level") != "asInvoker" or exec_level.attrib.get("uiAccess") != "false":
        raise PackageRejected("RT_MANIFEST must declare asInvoker with uiAccess=false")
    supported = [
        elem.attrib.get("Id")
        for elem in manifest_root.findall(f"{compat_v1}compatibility/{compat_v1}application/{compat_v1}supportedOS")
    ]
    if "{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}" not in supported:
        raise PackageRejected("RT_MANIFEST is missing Windows 10/11 supportedOS GUID")
    dpi = manifest_root.find(f"{asm_v3}application/{asm_v3}windowsSettings/{smi_2016}dpiAwareness")
    if dpi is None or (dpi.text or "").strip() != "PerMonitorV2":
        raise PackageRejected("RT_MANIFEST must declare PerMonitorV2 dpiAwareness")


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
    fd, tmp_name = tempfile.mkstemp(prefix=f".{archive_path.name}.", suffix=".tmp", dir=str(dest))
    os.close(fd)
    tmp_archive = Path(tmp_name)
    try:
        with zipfile.ZipFile(tmp_archive, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for name in sorted(payload):
                info = zipfile.ZipInfo(filename=name, date_time=(2026, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = 0o644 << 16
                archive.writestr(info, payload[name])
        os.replace(tmp_archive, archive_path)
    finally:
        try:
            tmp_archive.unlink()
        except OSError:
            pass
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

    verify_res_cmd = sub.add_parser("verify-resources")
    verify_res_cmd.add_argument("--exe", type=Path, required=True)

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
        elif args.command == "verify-resources":
            assert_windows_resources(args.exe.read_bytes(), read_identity(args.root))
            print(f"verified_resources={args.exe}")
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
