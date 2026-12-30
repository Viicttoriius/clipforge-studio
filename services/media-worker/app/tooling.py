"""Resolución dinámica de binarios multimedia locales sin rutas hardcodeadas."""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path


def _candidate_dirs() -> list[Path]:
    dirs: list[Path] = []
    # 1) Carpeta Scripts/bin del propio entorno virtual Python (donde vive yt-dlp instalado por uv)
    exe_dir = Path(sys.executable).resolve().parent
    dirs.append(exe_dir)

    # 2) En Windows, carpeta de enlaces de usuario de WinGet (%LOCALAPPDATA%\Microsoft\WinGet\Links)
    #    y paquetes portables Gyan.FFmpeg recién instalados en la sesión actual
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA")
        if local_app:
            winget_links = Path(local_app) / "Microsoft" / "WinGet" / "Links"
            if winget_links.is_dir():
                dirs.append(winget_links)
            winget_pkgs = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
            if winget_pkgs.is_dir():
                for pkg_bin in winget_pkgs.glob("Gyan.FFmpeg*/*/bin"):
                    if pkg_bin.is_dir():
                        dirs.append(pkg_bin)
    return dirs


def resolve_tool(configured_path: str | None, names: list[str]) -> str | None:
    if configured_path and configured_path.strip():
        p = Path(configured_path.strip())
        return str(p) if p.is_file() else None

    for name in names:
        found = shutil.which(name)
        if found:
            return found

    exts = [".exe", ".cmd", ".bat", ""] if os.name == "nt" else [""]
    for folder in _candidate_dirs():
        for name in names:
            for ext in exts:
                candidate = folder / f"{name}{ext}"
                if candidate.is_file():
                    return str(candidate)
    return None
