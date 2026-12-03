#!/usr/bin/env python3
"""Generate a deterministic Windows amd64 COFF resource object (.syso).

Embeds the Sci-Station app icon (RT_GROUP_ICON ID 3 for Wails, Explorer, and
Inno Setup), VS_VERSION_INFO metadata from VERSION and BUILD_NUMBER, and a
Per-Monitor DPIv2 + Windows 10/11 application manifest without external tools.
"""

from __future__ import annotations

import argparse
import os
import re
import struct
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ICON = Path("web/static/roundtable-mark.png")

RT_ICON = 3
RT_GROUP_ICON = 14
RT_VERSION = 16
RT_MANIFEST = 24

APP_ICON_GROUP_ID = 3
APP_ICON_ENTRY_ID = 1
DEFAULT_LANG_ID = 0x0409
DEFAULT_CODEPAGE = 0x04B0

IMAGE_FILE_MACHINE_AMD64 = 0x8664
IMAGE_SCN_CNT_INITIALIZED_DATA = 0x00000040
IMAGE_SCN_MEM_READ = 0x40000000
IMAGE_REL_AMD64_ADDR32NB = 0x0003
IMAGE_SYM_CLASS_STATIC = 3

VERSION_PATTERN = re.compile(
    r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta)?$"
)
BUILD_PATTERN = re.compile(r"^[1-9][0-9]*$")
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


class ResourceGenerationError(Exception):
    """Raised when inputs cannot produce a valid Windows resource object."""


def _align4(data: bytearray | bytes) -> bytes:
    rem = len(data) % 4
    if rem == 0:
        return bytes(data)
    return bytes(data) + (b"\x00" * (4 - rem))


def parse_version_tuple(version: str, build_number: str) -> tuple[int, int, int, int, bool]:
    match = VERSION_PATTERN.fullmatch(version)
    if match is None:
        raise ResourceGenerationError(
            "VERSION must be MAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH-beta"
        )
    if not BUILD_PATTERN.fullmatch(build_number):
        raise ResourceGenerationError("BUILD_NUMBER must be a positive decimal integer")
    major, minor, patch = int(match.group(1)), int(match.group(2)), int(match.group(3))
    build = int(build_number)
    for label, value in (("major", major), ("minor", minor), ("patch", patch), ("build", build)):
        if value > 0xFFFF:
            raise ResourceGenerationError(f"Windows version component {label}={value} exceeds 65535")
    is_prerelease = match.group(4) is not None
    return major, minor, patch, build, is_prerelease


def read_png_dimensions(png_bytes: bytes) -> tuple[int, int]:
    if len(png_bytes) < 33 or png_bytes[:8] != PNG_SIGNATURE or png_bytes[12:16] != b"IHDR":
        raise ResourceGenerationError("Icon source must be a valid PNG file")
    width, height = struct.unpack_from(">II", png_bytes, 16)
    if width == 0 or height == 0 or width > 256 or height > 256:
        raise ResourceGenerationError(
            f"Windows PNG icon dimensions must be between 1x1 and 256x256, got {width}x{height}"
        )
    return width, height


def build_group_icon_payload(png_bytes: bytes, icon_entry_id: int = APP_ICON_ENTRY_ID) -> bytes:
    width, height = read_png_dimensions(png_bytes)
    entry_width = 0 if width == 256 else width
    entry_height = 0 if height == 256 else height
    header = struct.pack("<HHH", 0, 1, 1)
    entry = struct.pack(
        "<BBBBHHIH",
        entry_width,
        entry_height,
        0,  # color count
        0,  # reserved
        1,  # planes
        32,  # bit count
        len(png_bytes),
        icon_entry_id,
    )
    return header + entry


def _version_node(key: str, value: bytes, *, is_text: bool, children: list[bytes] | None = None) -> bytes:
    key_utf16 = (key + "\x00").encode("utf-16le")
    value_len = (len(value) // 2) if is_text else len(value)
    node_type = 1 if is_text else 0

    body = bytearray()
    body.extend(struct.pack("<HHH", 0, value_len, node_type))
    body.extend(key_utf16)
    if value or children:
        body = bytearray(_align4(body))
    if value:
        body.extend(value)
    if children:
        for index, child in enumerate(children):
            body = bytearray(_align4(body))
            body.extend(child)
            if index + 1 < len(children):
                body = bytearray(_align4(body))
    if len(body) > 0xFFFF:
        raise ResourceGenerationError("VS_VERSION_INFO block exceeds 65535 bytes")
    struct.pack_into("<H", body, 0, len(body))
    return bytes(body)


def build_version_info_payload(version: str, build_number: str) -> bytes:
    major, minor, patch, build, is_prerelease = parse_version_tuple(version, build_number)
    file_version_ms = (major << 16) | minor
    file_version_ls = (patch << 16) | build
    file_flags = 0x00000002 if is_prerelease else 0x00000000  # VS_FF_PRERELEASE

    fixed_info = struct.pack(
        "<13I",
        0xFEEF04BD,  # dwSignature
        0x00010000,  # dwStrucVersion
        file_version_ms,
        file_version_ls,
        file_version_ms,
        file_version_ls,
        0x0000003F,  # dwFileFlagsMask
        file_flags,
        0x00040004,  # dwFileOS (VOS_NT_WINDOWS32)
        0x00000001,  # dwFileType (VFT_APP)
        0,  # dwFileSubtype
        0,  # dwFileDateMS
        0,  # dwFileDateLS
    )

    dotted = f"{major}.{minor}.{patch}.{build}"
    string_entries = [
        ("CompanyName", "Sci-Station"),
        ("FileDescription", "Sci-Station"),
        ("FileVersion", dotted),
        ("InternalName", "Sci-Station.exe"),
        ("OriginalFilename", "Sci-Station.exe"),
        ("ProductName", "Sci-Station"),
        ("ProductVersion", f"{version}+{build_number}"),
    ]
    string_nodes = [
        _version_node(k, (v + "\x00").encode("utf-16le"), is_text=True)
        for k, v in string_entries
    ]
    lang_hex = f"{DEFAULT_LANG_ID:04x}{DEFAULT_CODEPAGE:04x}"
    string_table = _version_node(lang_hex, b"", is_text=True, children=string_nodes)
    string_file_info = _version_node("StringFileInfo", b"", is_text=True, children=[string_table])

    translation_value = struct.pack("<HH", DEFAULT_LANG_ID, DEFAULT_CODEPAGE)
    translation_node = _version_node("Translation", translation_value, is_text=False)
    var_file_info = _version_node("VarFileInfo", b"", is_text=True, children=[translation_node])

    return _version_node(
        "VS_VERSION_INFO",
        fixed_info,
        is_text=False,
        children=[string_file_info, var_file_info],
    )


def build_manifest_payload(version: str, build_number: str) -> bytes:
    major, minor, patch, build, _ = parse_version_tuple(version, build_number)
    dotted = f"{major}.{minor}.{patch}.{build}"
    xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">\n'
        f'  <assemblyIdentity version="{dotted}" processorArchitecture="amd64" name="Sci-Station" type="win32"/>\n'
        '  <description>Sci-Station</description>\n'
        '  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">\n'
        '    <security>\n'
        '      <requestedPrivileges>\n'
        '        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>\n'
        '      </requestedPrivileges>\n'
        '    </security>\n'
        '  </trustInfo>\n'
        '  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">\n'
        '    <application>\n'
        '      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>\n'
        '    </application>\n'
        '  </compatibility>\n'
        '  <application xmlns="urn:schemas-microsoft-com:asm.v3">\n'
        '    <windowsSettings>\n'
        '      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>\n'
        '      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>\n'
        '      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>\n'
        '    </windowsSettings>\n'
        '  </application>\n'
        '</assembly>\n'
    )
    return xml.encode("utf-8")


def build_rsrc_section(resources: dict[int, dict[int, dict[int, bytes]]]) -> tuple[bytes, list[int]]:
    """Build a PE .rsrc section blob and the offsets needing ADDR32NB relocations."""
    sorted_types = sorted(resources)
    type_dir_size = 16 + 8 * len(sorted_types)

    name_dir_offsets: dict[int, int] = {}
    cursor = type_dir_size
    for res_type in sorted_types:
        name_dir_offsets[res_type] = cursor
        cursor += 16 + 8 * len(resources[res_type])

    lang_dir_offsets: dict[tuple[int, int], int] = {}
    for res_type in sorted_types:
        for res_id in sorted(resources[res_type]):
            lang_dir_offsets[(res_type, res_id)] = cursor
            cursor += 16 + 8 * len(resources[res_type][res_id])

    data_entry_offsets: dict[tuple[int, int, int], int] = {}
    for res_type in sorted_types:
        for res_id in sorted(resources[res_type]):
            for lang_id in sorted(resources[res_type][res_id]):
                data_entry_offsets[(res_type, res_id, lang_id)] = cursor
                cursor += 16

    payload_offsets: dict[tuple[int, int, int], int] = {}
    payload_blobs = bytearray()
    for res_type in sorted_types:
        for res_id in sorted(resources[res_type]):
            for lang_id in sorted(resources[res_type][res_id]):
                raw = resources[res_type][res_id][lang_id]
                payload_offsets[(res_type, res_id, lang_id)] = cursor + len(payload_blobs)
                payload_blobs.extend(_align4(raw))

    section = bytearray()

    def write_dir(entries: list[tuple[int, int]]) -> None:
        section.extend(struct.pack("<IIHHHH", 0, 0, 0, 0, 0, len(entries)))
        for entry_id, offset in entries:
            section.extend(struct.pack("<II", entry_id, offset))

    write_dir([(res_type, 0x80000000 | name_dir_offsets[res_type]) for res_type in sorted_types])

    for res_type in sorted_types:
        write_dir(
            [
                (res_id, 0x80000000 | lang_dir_offsets[(res_type, res_id)])
                for res_id in sorted(resources[res_type])
            ]
        )

    for res_type in sorted_types:
        for res_id in sorted(resources[res_type]):
            write_dir(
                [
                    (lang_id, data_entry_offsets[(res_type, res_id, lang_id)])
                    for lang_id in sorted(resources[res_type][res_id])
                ]
            )

    reloc_offsets: list[int] = []
    for res_type in sorted_types:
        for res_id in sorted(resources[res_type]):
            for lang_id in sorted(resources[res_type][res_id]):
                raw = resources[res_type][res_id][lang_id]
                entry_offset = len(section)
                assert entry_offset == data_entry_offsets[(res_type, res_id, lang_id)]
                reloc_offsets.append(entry_offset)
                section.extend(
                    struct.pack("<IIII", payload_offsets[(res_type, res_id, lang_id)], len(raw), 0, 0)
                )

    section.extend(payload_blobs)
    return bytes(section), reloc_offsets


def build_coff_object(rsrc_bytes: bytes, reloc_offsets: list[int]) -> bytes:
    header_size = 20
    section_header_size = 40
    raw_data_offset = header_size + section_header_size
    relocs_offset = raw_data_offset + len(rsrc_bytes)
    symtab_offset = relocs_offset + 10 * len(reloc_offsets)

    coff_header = struct.pack(
        "<HHIIIHH",
        IMAGE_FILE_MACHINE_AMD64,
        1,  # NumberOfSections
        0,  # TimeDateStamp (zero for reproducible builds)
        symtab_offset,
        1,  # NumberOfSymbols
        0,  # SizeOfOptionalHeader
        0,  # Characteristics
    )
    section_header = struct.pack(
        "<8sIIIIIIHHI",
        b".rsrc\x00\x00\x00",
        0,  # VirtualSize
        0,  # VirtualAddress
        len(rsrc_bytes),
        raw_data_offset,
        relocs_offset,
        0,  # PointerToLinenumbers
        len(reloc_offsets),
        0,  # NumberOfLinenumbers
        IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ,
    )
    relocs = b"".join(
        struct.pack("<IIH", offset, 0, IMAGE_REL_AMD64_ADDR32NB) for offset in reloc_offsets
    )
    symbol = struct.pack(
        "<8sIhHBB",
        b".rsrc\x00\x00\x00",
        0,  # Value
        1,  # SectionNumber (1-based)
        0,  # Type
        IMAGE_SYM_CLASS_STATIC,
        0,  # NumberOfAuxSymbols
    )
    string_table = struct.pack("<I", 4)
    return coff_header + section_header + rsrc_bytes + relocs + symbol + string_table


def generate_syso_bytes(root: Path, icon_path: Path | None = None) -> bytes:
    version = (root / "VERSION").read_text(encoding="utf-8").removesuffix("\n")
    build_number = (root / "BUILD_NUMBER").read_text(encoding="utf-8").removesuffix("\n")
    icon_file = icon_path if icon_path is not None else (root / DEFAULT_ICON)
    png_bytes = icon_file.read_bytes()

    resources = {
        RT_ICON: {APP_ICON_ENTRY_ID: {DEFAULT_LANG_ID: png_bytes}},
        RT_GROUP_ICON: {APP_ICON_GROUP_ID: {DEFAULT_LANG_ID: build_group_icon_payload(png_bytes)}},
        RT_VERSION: {1: {DEFAULT_LANG_ID: build_version_info_payload(version, build_number)}},
        RT_MANIFEST: {1: {DEFAULT_LANG_ID: build_manifest_payload(version, build_number)}},
    }
    rsrc_bytes, reloc_offsets = build_rsrc_section(resources)
    return build_coff_object(rsrc_bytes, reloc_offsets)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--icon", type=Path, default=None)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--exclusive",
        action="store_true",
        help="Fail instead of overwriting an existing file at --output.",
    )
    args = parser.parse_args(argv)
    try:
        blob = generate_syso_bytes(args.root, args.icon)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        # Stage the complete .syso into a sibling temporary file before atomic
        # publication so a write error or concurrent reader can never leave a
        # partial file at --output.
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{args.output.name}.", suffix=".tmp", dir=str(args.output.parent)
        )
        tmp_path = Path(tmp_name)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(blob)
            if args.exclusive:
                os.link(tmp_path, args.output)
            else:
                os.replace(tmp_path, args.output)
        finally:
            try:
                tmp_path.unlink()
            except OSError:
                pass
    except (OSError, ResourceGenerationError) as err:
        print(f"generate-windows-syso: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
