"""Pipeline de Capítulos Largos (YouTube 16:9): extracción/scoring de 5 miniaturas y render sin silencios + auto-teaser."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import av
import numpy as np
from scipy.ndimage import laplace

from .tooling import resolve_tool
from .video_segment import acquire_video_segment, media_has_audio_stream, run_ffmpeg_with_nvenc_fallback


def _score_frame_visual_quality(image_path: Path) -> tuple[float, str]:
    """
    Evalúa localmente un fotograma (nitidez Laplaciana + contraste + riqueza cromática) en escala 0..100.
    Sirve como pre-ranking objetivo y fallback cuando no hay proveedor multimodal autenticado.
    """
    with av.open(str(image_path)) as container:
        frame = next(container.decode(video=0))
        rgb = frame.to_ndarray(format="rgb24").astype(np.float32)

    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    mean_lum = float(np.mean(lum))
    contrast = float(np.std(lum))
    sharpness = float(np.var(laplace(lum)))
    rg = rgb[:, :, 0] - rgb[:, :, 1]
    yb = 0.5 * (rgb[:, :, 0] + rgb[:, :, 1]) - rgb[:, :, 2]
    colorfulness = float(np.sqrt(np.std(rg) ** 2 + np.std(yb) ** 2))

    # Penalizar pantallas demasiado oscuras (<25) o quemadas (>235) típicas de transiciones/cargas
    exposure_factor = 1.0
    if mean_lum < 25.0 or mean_lum > 235.0:
        exposure_factor = 0.45

    sharp_norm = min(1.0, np.log1p(max(0.0, sharpness)) / 8.2)
    contrast_norm = min(1.0, contrast / 68.0)
    color_norm = min(1.0, colorfulness / 75.0)

    raw_score = (0.45 * sharp_norm + 0.30 * contrast_norm + 0.25 * color_norm) * 100.0 * exposure_factor
    score = round(float(np.clip(raw_score, 5.0, 99.0)), 1)
    reason = f"Nitidez={sharp_norm * 100:.0f}% · Contraste={contrast_norm * 100:.0f}% · Color={color_norm * 100:.0f}%"
    return score, reason


def extract_candidate_thumbnails(
    *,
    vod_id: str,
    timestamps_sec: list[float],
    output_dir: str,
    local_path: str | None = None,
    source_url: str | None = None,
    ffmpeg_path: str | None = None,
    yt_dlp_path: str | None = None,
) -> dict[str, Any]:
    ffmpeg_bin = resolve_tool(ffmpeg_path, ["ffmpeg"])
    if not ffmpeg_bin:
        raise RuntimeError("No se encontró `ffmpeg` para extraer fotogramas de miniatura.")

    out_dir = Path(output_dir).resolve() / "thumbnails"
    out_dir.mkdir(parents=True, exist_ok=True)

    frames_out: list[dict[str, Any]] = []
    for idx, ts in enumerate(timestamps_sec[:5]):
        t = max(0.0, round(float(ts), 2))
        jpg_path = out_dir / f"{vod_id}_thumb_{idx}.jpg"

        src_video, eff_start, _, _ = acquire_video_segment(
            segment_id=f"{vod_id}_th{idx}",
            start_sec=max(0.0, t - 0.5),
            end_sec=t + 1.5,
            work_dir=out_dir / "_seg",
            local_path=local_path,
            source_url=source_url,
            ffmpeg_path=ffmpeg_bin,
            yt_dlp_path=yt_dlp_path,
        )
        seek_t = t if local_path else max(0.0, eff_start + 0.4)

        cmd = [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            f"{seek_t:.3f}",
            "-i",
            str(src_video),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            str(jpg_path),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120, check=False)
        if res.returncode != 0 or not jpg_path.is_file():
            continue

        score, reason = _score_frame_visual_quality(jpg_path)
        frames_out.append(
            {
                "index": idx,
                "atSec": t,
                "path": str(jpg_path),
                "heuristicScore": score,
                "heuristicReason": reason,
            }
        )

    return {"vodId": vod_id, "frames": frames_out}


def render_longform_video(
    *,
    vod_id: str,
    intervals: list[dict[str, Any]],
    output_dir: str,
    local_path: str | None = None,
    source_url: str | None = None,
    ffmpeg_path: str | None = None,
    yt_dlp_path: str | None = None,
) -> dict[str, Any]:
    """
    Ensambla el Capítulo Largo 16:9 ([Auto-Teaser] + [Tramos limpios de silencios/BRB]) usando `h264_nvenc`
    con fallback automático a `libx264`. Renderiza cada tramo con parámetros idénticos y los une con demuxer `concat`
    para soportar cientos de cortes sin desbordar la RAM de `filter_complex`.
    """
    if not intervals:
        raise ValueError("La lista de intervalos para renderizar el vídeo largo está vacía.")

    ffmpeg_bin = resolve_tool(ffmpeg_path, ["ffmpeg"])
    if not ffmpeg_bin:
        raise RuntimeError("No se encontró `ffmpeg` para renderizar el capítulo largo.")

    out_dir = Path(output_dir).resolve()
    parts_dir = out_dir / "longform_parts"
    parts_dir.mkdir(parents=True, exist_ok=True)
    for old in parts_dir.glob("part_*.mp4"):
        old.unlink(missing_ok=True)

    part_files: list[Path] = []
    encoder_used = "libx264"
    total_duration = 0.0

    for idx, item in enumerate(intervals):
        s_sec = float(item["startSec"])
        e_sec = float(item["endSec"])
        if e_sec - s_sec < 0.4:
            continue
        kind = str(item.get("kind") or "content")

        src_video, eff_start, eff_end, _ = acquire_video_segment(
            segment_id=f"{vod_id}_lf{idx}",
            start_sec=s_sec,
            end_sec=e_sec,
            work_dir=parts_dir / "_dl",
            local_path=local_path,
            source_url=source_url,
            ffmpeg_path=ffmpeg_bin,
            yt_dlp_path=yt_dlp_path,
        )
        dur = max(0.4, round(eff_end - eff_start, 3))
        has_audio = media_has_audio_stream(src_video)

        # Escalado uniforme a 16:9 par + ligero fade out al cierre del auto-teaser inicial
        vf_parts = ["scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1"]
        if kind == "teaser" and dur > 1.2:
            vf_parts.append(f"fade=t=out:st={max(0.0, dur - 0.45):.2f}:d=0.45")

        pre_args = [
            "-ss",
            f"{eff_start:.3f}",
            "-t",
            f"{dur:.3f}",
            "-i",
            str(src_video),
            "-vf",
            ",".join(vf_parts),
        ]
        if has_audio:
            af = "loudnorm=I=-14:TP=-1.5:LRA=11"
            if kind == "teaser" and dur > 1.2:
                af += f",afade=t=out:st={max(0.0, dur - 0.45):.2f}:d=0.45"
            post_args = ["-r", "60", "-af", af, "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "160k"]
        else:
            # Pista de silencio AAC estéreo 48kHz para que `concat` nunca falle si algún tramo no tenía audio
            pre_args = [
                "-ss",
                f"{eff_start:.3f}",
                "-t",
                f"{dur:.3f}",
                "-i",
                str(src_video),
                "-f",
                "lavfi",
                "-t",
                f"{dur:.3f}",
                "-i",
                "anullsrc=channel_layout=stereo:sample_rate=48000",
                "-vf",
                ",".join(vf_parts),
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
            ]
            post_args = ["-r", "60", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "160k"]

        part_path = parts_dir / f"part_{idx:04d}.mp4"
        encoder_used = run_ffmpeg_with_nvenc_fallback(
            ffmpeg_bin=ffmpeg_bin,
            pre_encoder_args=pre_args,
            post_encoder_args=post_args,
            out_path=part_path,
        )
        part_files.append(part_path)
        total_duration += dur

    if not part_files:
        raise RuntimeError("No se generó ningún fragmento válido para el capítulo largo.")

    concat_list = parts_dir / "concat_list.txt"
    concat_lines = [f"file '{p.name}'" for p in part_files]
    concat_list.write_text("\n".join(concat_lines) + "\n", encoding="utf-8")

    final_out = out_dir / f"{vod_id}_youtube_longform.mp4"
    concat_cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        "concat_list.txt",
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        str(final_out),
    ]
    res = subprocess.run(concat_cmd, cwd=str(parts_dir), capture_output=True, text=True, timeout=600, check=False)
    if res.returncode != 0 or not final_out.is_file():
        tail = (res.stderr or res.stdout or "error concat").strip()[-400:]
        raise RuntimeError(f"Fallo concatenando capítulo largo: {tail}")

    for p in part_files:
        p.unlink(missing_ok=True)
    concat_list.unlink(missing_ok=True)

    return {
        "vodId": vod_id,
        "renderPath": str(final_out),
        "encoderUsed": encoder_used,
        "durationSec": round(total_duration, 3),
        "sizeBytes": final_out.stat().st_size,
        "partsMerged": len(part_files),
    }
