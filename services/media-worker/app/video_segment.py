"""Ingesta Fase 2 selectiva (`yt-dlp --download-sections`) y wrapper FFmpeg con fallback `h264_nvenc` -> `libx264`."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import av

from .tooling import resolve_tool

_nvenc_cache: dict[str, bool] = {}


def ffmpeg_supports_nvenc(ffmpeg_bin: str) -> bool:
    if ffmpeg_bin in _nvenc_cache:
        return _nvenc_cache[ffmpeg_bin]
    res = subprocess.run(
        [ffmpeg_bin, "-hide_banner", "-encoders"],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    ok = res.returncode == 0 and ("h264_nvenc" in res.stdout)
    _nvenc_cache[ffmpeg_bin] = ok
    return ok


def media_has_audio_stream(media_path: Path) -> bool:
    try:
        with av.open(str(media_path)) as container:
            return any(s.type == "audio" for s in container.streams)
    except Exception:
        return False


def run_ffmpeg_with_nvenc_fallback(
    *,
    ffmpeg_bin: str,
    pre_encoder_args: list[str],
    post_encoder_args: list[str],
    out_path: Path,
    cwd: Path | None = None,
    timeout_sec: int = 1800,
) -> str:
    """
    Intenta renderizar con aceleración por hardware NVIDIA (`h264_nvenc`).
    Si el sistema no tiene GPU/driver disponible o falla NVENC en runtime, cae automáticamente a `libx264` (CPU).
    """
    out_path.parent.mkdir(parents=True, exist_ok=True)
    candidates: list[tuple[str, list[str]]] = []
    if ffmpeg_supports_nvenc(ffmpeg_bin):
        candidates.append(
            (
                "h264_nvenc",
                [
                    "-c:v",
                    "h264_nvenc",
                    "-preset",
                    "p5",
                    "-rc",
                    "vbr",
                    "-cq",
                    "21",
                    "-b:v",
                    "8M",
                    "-maxrate",
                    "12M",
                    "-pix_fmt",
                    "yuv420p",
                ],
            )
        )
    candidates.append(
        (
            "libx264",
            [
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "20",
                "-pix_fmt",
                "yuv420p",
            ],
        )
    )

    last_error = ""
    for encoder_name, enc_flags in candidates:
        cmd = [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            *pre_encoder_args,
            *enc_flags,
            *post_encoder_args,
            "-movflags",
            "+faststart",
            str(out_path),
        ]
        res = subprocess.run(
            cmd,
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
        if res.returncode == 0 and out_path.is_file() and out_path.stat().st_size > 0:
            return encoder_name
        last_error = (res.stderr or res.stdout or f"exit={res.returncode}").strip()
        out_path.unlink(missing_ok=True)

    raise RuntimeError(f"FFmpeg falló al renderizar vídeo ({last_error[-500:]})")


def acquire_video_segment(
    *,
    segment_id: str,
    start_sec: float,
    end_sec: float,
    work_dir: Path,
    local_path: str | None = None,
    source_url: str | None = None,
    ffmpeg_path: str | None = None,
    yt_dlp_path: str | None = None,
) -> tuple[Path, float, float, bool]:
    """
    Obtiene el vídeo fuente para `[start_sec, end_sec]`:
    - Si hay grabación local OBS (`local_path`), devuelve la ruta directa con offsets `[start_sec, end_sec]` (`is_trimmed=False`)
      para recortar directamente en una sola pasada de GPU sin copia temporal.
    - Si es un VOD remoto (Twitch/Kick), descarga SOLO ese tramo con `yt-dlp --download-sections "*start-end"`
      y devuelve el MP4 descargado con offsets `[0, end-start]` (`is_trimmed=True`).
    """
    if end_sec <= start_sec:
        raise ValueError("end_sec debe ser mayor que start_sec")

    if local_path:
        src = Path(local_path).resolve()
        if not src.is_file():
            raise FileNotFoundError(f"Grabación local no encontrada: {src}")
        return src, start_sec, end_sec, False

    if not source_url:
        raise ValueError("El VOD no tiene ni `local_path` ni `source_url` para obtener el segmento de vídeo.")

    ffmpeg_bin = resolve_tool(ffmpeg_path, ["ffmpeg"])
    if not ffmpeg_bin:
        raise RuntimeError("Se requiere `ffmpeg` instalado para descargar segmentos selectivos de VODs remotos.")

    work_dir.mkdir(parents=True, exist_ok=True)
    seg_out = work_dir / f"seg_{segment_id}_{int(start_sec)}_{int(end_sec)}.mp4"
    if seg_out.is_file() and seg_out.stat().st_size > 1024:
        return seg_out, 0.0, round(end_sec - start_sec, 3), True

    yt_bin = resolve_tool(yt_dlp_path, ["yt-dlp"])
    yt_prefix = [yt_bin] if yt_bin and yt_dlp_path else [sys.executable, "-m", "yt_dlp"]

    tpl = str(work_dir / f"seg_{segment_id}_{int(start_sec)}_{int(end_sec)}.%(ext)s")
    cmd = [
        *yt_prefix,
        "--no-playlist",
        "--no-warnings",
        "--ffmpeg-location",
        ffmpeg_bin,
        "--download-sections",
        f"*{start_sec:.3f}-{end_sec:.3f}",
        "--force-keyframes-at-cuts",
        "-f",
        "bv*[height<=1080]+ba/b[height<=1080]/b",
        "--merge-output-format",
        "mp4",
        "-o",
        tpl,
        source_url,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=1800, check=False)
    matches = list(work_dir.glob(f"seg_{segment_id}_{int(start_sec)}_{int(end_sec)}.*"))
    if res.returncode != 0 or not matches:
        tail = (res.stderr or res.stdout or "fallo desconocido").strip()[-500:]
        raise RuntimeError(f"yt-dlp --download-sections falló: {tail}")

    return matches[0], 0.0, round(end_sec - start_sec, 3), True
