#!/usr/bin/env python3
"""Brand a Bun-compiled Windows exe in place.

Bun's --windows-icon/--windows-title flags only work when compiling
ON Windows, so on Linux we patch the PE resources afterwards: the
existing RT_ICON image is replaced with the P2Jora 256px PNG and the
RT_VERSION block is rewritten (ProductName P2Jora, CompanyName
XolveKart, ...). Only one icon size (256) fits the existing resource
slots; Windows scales it down for taskbar/Explorer. The native exe
(desktop/native) carries the full multi-size .ico instead.

Usage: python3 brand-exe.py <exe> <icon-256.png>
Pure stdlib — no pefile needed.
"""
import struct, sys

exe_path, icon_path = sys.argv[1], sys.argv[2]
data = bytearray(open(exe_path, "rb").read())
icon = open(icon_path, "rb").read()
assert icon[:8] == b"\x89PNG\r\n\x1a\n", "icon must be a PNG"

# ---- locate sections + resource directory -------------------------------
e_lfanew = struct.unpack_from("<I", data, 0x3C)[0]
assert data[e_lfanew:e_lfanew + 4] == b"PE\0\0"
coff = e_lfanew + 4
n_sections = struct.unpack_from("<H", data, coff + 2)[0]
opt_size = struct.unpack_from("<H", data, coff + 16)[0]
opt = coff + 20
magic = struct.unpack_from("<H", data, opt)[0]
assert magic == 0x20B, "expected PE32+"
checksum_off = opt + 64
dirs = opt + 112  # PE32+ data directories
rsrc_rva, rsrc_size = struct.unpack_from("<II", data, dirs + 2 * 8)
sections = []
for i in range(n_sections):
    off = opt + opt_size + i * 40
    vsize, vaddr, raw_size, raw_ptr = struct.unpack_from("<IIII", data, off + 8)
    sections.append((vaddr, max(vsize, raw_size), raw_ptr))


def rva_to_off(rva):
    for vaddr, span, raw_ptr in sections:
        if vaddr <= rva < vaddr + span:
            return raw_ptr + (rva - vaddr)
    raise ValueError(f"RVA {rva:#x} not in any section")


rsrc_off = rva_to_off(rsrc_rva)


def walk(dir_off, depth=0):
    """Yield (type_id, data_entry_off, data_rva, size)."""
    _, _, _, _, n_named, n_id = struct.unpack_from("<IIHHHH", data, dir_off)
    for i in range(n_named + n_id):
        name, target = struct.unpack_from("<II", data, dir_off + 16 + i * 8)
        if target & 0x80000000:
            sub = rsrc_off + (target & 0x7FFFFFFF)
            if depth == 0:
                yield from ((name,) + rest for rest in walk(sub, depth + 1))
            else:
                yield from walk(sub, depth + 1)
        else:
            entry_off = rsrc_off + target
            data_rva, size = struct.unpack_from("<II", data, entry_off)
            yield (entry_off, data_rva, size)


resources = {}
for type_id, entry_off, data_rva, size in walk(rsrc_off):
    resources.setdefault(type_id, []).append((entry_off, data_rva, size))

# ---- replace icon image ---------------------------------------------------
entry_off, icon_rva, icon_size = resources[3][0]  # RT_ICON
assert len(icon) <= icon_size, "new icon larger than existing slot"
off = rva_to_off(icon_rva)
data[off:off + len(icon)] = icon
struct.pack_into("<I", data, entry_off + 4, len(icon))  # data entry Size
# RT_GROUP_ICON: update bytesInRes of first entry
g_entry, g_rva, g_size = resources[14][0]
g_off = rva_to_off(g_rva)
struct.pack_into("<I", data, g_off + 6 + 8, len(icon))
print(f"icon replaced: {icon_size} -> {len(icon)} bytes (256px PNG)")

# ---- rewrite version info -------------------------------------------------
def align4(b):
    return b + b"\0" * (-len(b) % 4)


def block(key, value, children=b"", vtype=1):
    key_b = key.encode("utf-16-le") + b"\0\0"
    if isinstance(value, str):
        val_b = b"" if children else value.encode("utf-16-le") + b"\0\0"
        vlen = 0 if children else len(value) + 1
    else:
        val_b, vlen = value, len(value)
    body = align4(struct.pack("<HHH", 0, vlen, vtype) + key_b)
    body += align4(val_b) if children else val_b
    body += children
    return struct.pack("<H", len(body)) + body[2:]


strings = [
    ("CompanyName", "XolveKart"),
    ("FileDescription", "P2Jora by XolveKart"),
    ("FileVersion", "1.0.0.0"),
    ("LegalCopyright", "© XolveKart"),
    ("OriginalFilename", "P2Jora.exe"),
    ("ProductName", "P2Jora"),
    ("ProductVersion", "1.0.0.0"),
]
string_table = block("040904b0", "", b"".join(
    align4(block(k, v)) for k, v in strings))
string_file_info = block("StringFileInfo", "", align4(string_table))
var = block("Translation", struct.pack("<HH", 0x0409, 1200), vtype=0)
var_file_info = block("VarFileInfo", "", align4(var))
fixed = struct.pack(
    "<13I",
    0xFEEF04BD, 0x00010000,          # signature, struct version
    0x00010000, 0x00000000,          # file version 1.0.0.0
    0x00010000, 0x00000000,          # product version 1.0.0.0
    0x3F, 0, 0x40004, 1, 0, 0, 0)   # flags mask/flags, OS, type, subtype, date
version_blob = block("VS_VERSION_INFO", fixed,
                     align4(string_file_info) + align4(var_file_info),
                     vtype=0)

v_entry, v_rva, v_size = resources[16][0]  # RT_VERSION
assert len(version_blob) <= v_size, \
    f"version blob {len(version_blob)} > slot {v_size}"
off = rva_to_off(v_rva)
data[off:off + v_size] = version_blob + b"\0" * (v_size - len(version_blob))
struct.pack_into("<I", data, v_entry + 4, len(version_blob))
print(f"version info rewritten: {len(version_blob)} bytes "
      f"(slot was {v_size})")

# PE checksum no longer matches; zero it (Windows ignores it for apps).
struct.pack_into("<I", data, checksum_off, 0)
open(exe_path, "wb").write(data)
print("branded:", exe_path)
