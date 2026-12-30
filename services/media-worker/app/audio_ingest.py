"""Ingesta Fase 1: extracción/descarga exclusiva de pista de audio (jamás descarga el VOD 1080p60 completo)."""

from __future__ import annotations

import subprocess
import sys
import wave
from pathlib import Path
from typing import Any

import av
import numpy as np

from .tooling import resolve_tool

TARGET_SAMPLE_RATE = 16_000


def _decode_to_wav16k_pyav(input_media: Path, out_wav: Path) -> float:
    """Fallback nativo en C vía PyAV: convierte cualquier contenedor de audio/vídeo a WAV PCM 16 kHz mono."""
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    resampler = av.AudioResampler(format="s16", layout="mono", rate=TARGET_SAMPLE_RATE)
    total_samples = 0

    with av.open(str(input_media)) as container:
        audio_streams = [s for s in container.streams if s.type == "audio"]
        if not audio_streams:
            raise RuntimeError(f"El archivo {input_media.name} no contiene ninguna pista de audio.")
        stream = audio_streams[0]

        with wave.open(str(out_wav), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(TARGET_SAMPLE_RATE)

            for frame in container.decode(stream):
                resampled_frames = resampler.resample(frame)
                for rf in resampled_frames:
                    arr = rf.to_ndarray()
                    pcm = np.ascontiguousarray(arr.reshape(-1), dtype=np.int16)
                    wf.writeframes(pcm.tobytes())
                    total_samples += pcm.size

            for rf in resampler.resample(None):
                arr = rf.to_ndarray()
                pcm = np.ascontiguousarray(arr.reshape(-1), dtype=np.int16)
                wf.writeframes(pcm.tobytes())
                total_samples += pcm.size

    return round(total_samples / float(TARGET_SAMPLE_RATE), 3)


def _convert_to_wav16k_and_preview(
    source_media: Path,
    out_wav: Path,
    out_preview_m4a: Path | None,
    ffmpeg_bin: str | None,
) -> tuple[float, str | None]:
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    preview_created: str | None = None

    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(source_media),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(TARGET_SAMPLE_RATE),
            "-c:a",
            "pcm_s16le",
            str(out_wav),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=1800, check=False)
        if res.returncode != 0 or not out_wav.is_file():
            duration = _decode_to_wav16k_pyav(source_media, out_wav)
        else:
            with wave.open(str(out_wav), "rb") as wf:
                duration = round(wf.getnframes() / float(wf.getframerate() or TARGET_SAMPLE_RATE), 3)

        if out_preview_m4a is not None:
            prev_cmd = [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(out_wav),
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                str(out_preview_m4a),
            ]
            prev_res = subprocess.run(prev_cmd, capture_output=True, text=True, timeout=600, check=False)
            if prev_res.returncode == 0 and out_preview_m4a.is_file():
                preview_created = str(out_preview_m4a)
        return duration, preview_created

    duration = _decode_to_wav16k_pyav(source_media, out_wav)
    return duration, None


def ingest_audio_phase1(
    *,
    vod_id: str,
    output_dir: str,
    local_path: str | None = None,
    source_url: str | None = None,
    ffmpeg_path: str | None = None,
    yt_dlp_path: str | None = None,
) -> dict[str, Any]:
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    out_wav = out_dir / f"{vod_id}.16k.wav"
    out_preview = out_dir / f"{vod_id}.preview.m4a"
    ffmpeg_bin = resolve_tool(ffmpeg_path, ["ffmpeg"])

    if local_path:
        src = Path(local_path).resolve()
        if not src.is_file():
            raise FileNotFoundError(f"Grabación local no encontrada: {src}")
        duration_sec, preview_path = _convert_to_wav16k_and_preview(src, out_wav, out_preview, ffmpeg_bin)
        return {
            "vodId": vod_id,
            "mode": "local_extract",
            "wavPath": str(out_wav),
            "previewAudioPath": preview_path,
            "wavSizeBytes": out_wav.stat().st_size,
            "durationSec": duration_sec,
        }

    if not source_url:
        raise ValueError("Se requiere `local_path` o `source_url` para la Ingesta Fase 1.")

    yt_dlp_bin = resolve_tool(yt_dlp_path, ["yt-dlp"])
    yt_cmd_prefix = [yt_dlp_bin] if yt_dlp_bin and yt_dlp_path else [sys.executable, "-m", "yt_dlp"]

    # Selecciona exclusivamente variantes de solo audio en Twitch/Kick HLS o mejor pista de audio disponible
    raw_template = str(out_dir / f"{vod_id}.raw_audio.%(ext)s")
    for leftover in out_dir.glob(f"{vod_id}.raw_audio.*"):
        leftover.unlink(missing_ok=True)

    dl_cmd = [
        *yt_cmd_prefix,
        "--no-playlist",
        "--no-warnings",
        "-f",
        "Audio_Only/audio_only/ba/bestaudio/worst",
        "-o",
        raw_template,
        source_url,
    ]
    res = subprocess.run(dl_cmd, capture_output=True, text=True, timeout=3600, check=False)
    downloaded = list(out_dir.glob(f"{vod_id}.raw_audio.*"))
    if res.returncode != 0 or not downloaded:
        err_tail = (res.stderr or res.stdout or "fallo desconocido").strip()[-500:]
        raise RuntimeError(f"yt-dlp falló extrayendo pista de audio: {err_tail}")

    raw_file = downloaded[0]
    try:
        duration_sec, preview_path = _convert_to_wav16k_and_preview(raw_file, out_wav, out_preview, ffmpeg_bin)
    finally:
        raw_file.unlink(missing_ok=True)

    return {
        "vodId": vod_id,
        "mode": "remote_audio_only",
        "wavPath": str(out_wav),
        "previewAudioPath": preview_path,
        "wavSizeBytes": out_wav.stat().st_size,
        "durationSec": duration_sec,
    }
