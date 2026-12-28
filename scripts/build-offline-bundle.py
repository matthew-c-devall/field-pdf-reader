#!/usr/bin/env python3
"""Build FieldPDFReader-Offline-macOS-Linux-Windows.zip with Unix executable bits preserved."""
from __future__ import annotations

import stat
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "dist"
ZIP_NAME = "FieldPDFReader-Offline-macOS-Linux-Windows.zip"
BUNDLE_DIR = "FieldPDFReader"

REQUIRED_FILES = [
    "index.html",
    "app.js",
    "app.css",
    "app.ico",
    "serve.py",
    "serve.ps1",
    "Start-PDF-Reader.bat",
    "Start-PDF-Reader.command",
    "start-pdf-reader.sh",
    "README.txt",
    "LICENSE",
]
REQUIRED_DIRS = ["vendor"]
EXECUTABLE_NAMES = {
    "Start-PDF-Reader.command",
    "start-pdf-reader.sh",
}


def unix_attr(mode: int) -> int:
    return (mode & 0xFFFF) << 16


def add_file(zf: zipfile.ZipFile, src: Path, arcname: str) -> None:
    info = zipfile.ZipInfo.from_file(src, arcname)
    info.create_system = 3  # Unix, so unzip restores permission bits
    mode = 0o755 if src.name in EXECUTABLE_NAMES else 0o644
    info.external_attr = unix_attr(stat.S_IFREG | mode)
    info.compress_type = zipfile.ZIP_DEFLATED
    with src.open("rb") as fh:
        zf.writestr(info, fh.read())


def add_dir(zf: zipfile.ZipFile, src: Path, arcname: str) -> None:
    info = zipfile.ZipInfo(arcname.rstrip("/") + "/")
    info.create_system = 3
    info.external_attr = unix_attr(stat.S_IFDIR | 0o755)
    zf.writestr(info, b"")
    for child in sorted(src.iterdir(), key=lambda p: p.name.lower()):
        child_arc = f"{arcname.rstrip('/')}/{child.name}"
        if child.is_dir():
            add_dir(zf, child, child_arc)
        elif child.is_file():
            add_file(zf, child, child_arc)


def main() -> int:
    missing = [name for name in REQUIRED_FILES + REQUIRED_DIRS if not (ROOT / name).exists()]
    if missing:
        print("Missing required files:", ", ".join(missing), file=sys.stderr)
        return 1

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    zip_path = OUT_DIR / ZIP_NAME
    if zip_path.exists():
        zip_path.unlink()

    with zipfile.ZipFile(zip_path, "w") as zf:
        dir_info = zipfile.ZipInfo(BUNDLE_DIR + "/")
        dir_info.create_system = 3
        dir_info.external_attr = unix_attr(stat.S_IFDIR | 0o755)
        zf.writestr(dir_info, b"")
        for name in REQUIRED_FILES:
            add_file(zf, ROOT / name, f"{BUNDLE_DIR}/{name}")
        for name in REQUIRED_DIRS:
            add_dir(zf, ROOT / name, f"{BUNDLE_DIR}/{name}")

    print(f"Wrote {zip_path} ({zip_path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
