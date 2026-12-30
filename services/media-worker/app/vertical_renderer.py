"""Compositor FFmpeg de Plantillas de Escena Verticales 9:16 (1080x1920) + quemado de subtítulos .ass."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .ass_subtitles import build_word_by_word_ass
from .tooling import resolve_tool
from .video_segment import acquire_video_segment, media_has_audio_stream, run_ffmpeg_with_nvenc_fallback


def _even(val: float, minimum: int = 2) -> int:
    n = max(minimum, int(round(val)))
    return n if n % 2 == 0 else n - 1


def _build_vertical_filter_graph(
    *,
    layout: dict[str, Any],
    duration_sec: float,
    ass_filename: str | None,
    overlay_inputs: list[tuple[int, dict[str, Any]]],
) -> str:
    canvas = layout.get("canvas") or {}
    cw = _even(float(canvas.get("width") or 1080), 320)
    ch = _even(float(canvas.get("height") or 1920), 320)
    bg_blur = bool(layout.get("backgroundBlur", True))

    chains: list[str] = []
    if bg_blur:
        chains.append(
            f"[0:v]scale={cw}:{ch}:force_original_aspect_ratio=increase,"
            f"crop={cw}:{ch},boxblur=24:4,eq=brightness=-0.10,setsar=1[bg0]"
        )
    else:
        chains.append(f"color=c=black:s={cw}x{ch}:d={duration_sec:.3f},setsar=1[bg0]")

    layers = [
        l
        for l in (layout.get("layers") or [])
        if isinstance(l, dict) and l.get("enabled", True) and l.get("kind") != "subtitles"
    ]
    layers.sort(key=lambda l: int(l.get("zIndex", 0)))

    overlay_input_by_id = {str(layer["id"]): inp_idx for inp_idx, layer in overlay_inputs}

    curr_bg = "bg0"
    step = 0
    for layer in layers:
        kind = str(layer.get("kind") or "")
        target = layer.get("target") or {}
        tw = _even(cw * float(target.get("w", 1.0)), 16)
        th = _even(ch * float(target.get("h", 1.0)), 16)
        tx = max(0, min(cw - tw, int(round(cw * float(target.get("x", 0.0))))))
        ty = max(0, min(ch - th, int(round(ch * float(target.get("y", 0.0))))))

        layer_id = str(layer.get("id") or f"l{step}")
        layer_tag = f"ly{step}"
        next_bg = f"bg{step + 1}"

        if kind == "overlay_image" and layer_id in overlay_input_by_id:
            inp_idx = overlay_input_by_id[layer_id]
            chains.append(f"[{inp_idx}:v]scale={tw}:{th}[{layer_tag}]")
            chains.append(f"[{curr_bg}][{layer_tag}]overlay={tx}:{ty}:shortest=1[{next_bg}]")
            curr_bg = next_bg
            step += 1
            continue

        src = layer.get("source")
        if not isinstance(src, dict):
            continue
        sx = max(0.0, min(0.98, float(src.get("x", 0.0))))
        sy = max(0.0, min(0.98, float(src.get("y", 0.0))))
        sw = max(0.02, min(1.0 - sx, float(src.get("w", 1.0))))
        sh = max(0.02, min(1.0 - sy, float(src.get("h", 1.0))))

        chains.append(
            f"[0:v]crop=iw*{sw:.4f}:ih*{sh:.4f}:iw*{sx:.4f}:ih*{sy:.4f},"
            f"scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},setsar=1[{layer_tag}]"
        )
        chains.append(f"[{curr_bg}][{layer_tag}]overlay={tx}:{ty}:eof_action=pass[{next_bg}]")
        curr_bg = next_bg
        step += 1

    subs_enabled = any(
        isinstance(l, dict) and l.get("kind") == "subtitles" and l.get("enabled", True)
        for l in (layout.get("layers") or [])
    )
    if ass_filename and subs_enabled:
        chains.append(f"[{curr_bg}]ass=filename='{ass_filename}'[vout]")
    else:
        chains.append(f"[{curr_bg}]null[vout]")

    return ";".join(chains)


def render_vertical_clip(
    *,
    clip_id: str,
    start_sec: float,
    end_sec: float,
    layout: dict[str, Any],
    words: list[dict[str, Any]],
    burn_subtitles: bool,
    output_dir: str,
    local_path: str | None = None,
    source_url: str | None = None,
    ffmpeg_path: str | None = None,
    yt_dlp_path: str | None = None,
) -> dict[str, Any]:
    ffmpeg_bin = resolve_tool(ffmpeg_path, ["ffmpeg"])
    if not ffmpeg_bin:
        raise RuntimeError("No se encontró `ffmpeg` para renderizar el clip vertical 9:16.")

    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    src_video, eff_start, eff_end, _ = acquire_video_segment(
        segment_id=clip_id,
        start_sec=start_sec,
        end_sec=end_sec,
        work_dir=out_dir / "segments",
        local_path=local_path,
        source_url=source_url,
        ffmpeg_path=ffmpeg_bin,
        yt_dlp_path=yt_dlp_path,
    )
    duration_sec = max(0.5, round(eff_end - eff_start, 3))

    ass_rel_name: str | None = None
    ass_full_path: Path | None = None
    if burn_subtitles and words:
        ass_rel_name = f"{clip_id}.ass"
        ass_full_path = build_word_by_word_ass(
            words=words,
            clip_start_sec=start_sec,
            clip_end_sec=end_sec,
            style=layout.get("subtitles") or {},
            out_ass_path=out_dir / ass_rel_name,
            canvas_width=int((layout.get("canvas") or {}).get("width") or 1080),
            canvas_height=int((layout.get("canvas") or {}).get("height") or 1920),
        )

    # Entradas adicionales si la plantilla usa capas `overlay_image` existentes en disco
    overlay_inputs: list[tuple[int, dict[str, Any]]] = []
    extra_input_args: list[str] = []
    next_input_idx = 1
    for layer in layout.get("layers") or []:
        if isinstance(layer, dict) and layer.get("enabled", True) and layer.get("kind") == "overlay_image":
            asset = layer.get("assetPath")
            if asset and Path(str(asset)).is_file():
                extra_input_args.extend(["-loop", "1", "-t", f"{duration_sec:.3f}", "-i", str(Path(str(asset)).resolve())])
                overlay_inputs.append((next_input_idx, layer))
                next_input_idx += 1

    filter_graph = _build_vertical_filter_graph(
        layout=layout,
        duration_sec=duration_sec,
        ass_filename=ass_rel_name,
        overlay_inputs=overlay_inputs,
    )

    has_audio = media_has_audio_stream(src_video)
    pre_args: list[str] = [
        "-ss",
        f"{eff_start:.3f}",
        "-t",
        f"{duration_sec:.3f}",
        "-i",
        str(src_video),
        *extra_input_args,
        "-filter_complex",
        filter_graph,
        "-map",
        "[vout]",
    ]

    post_args: list[str] = ["-r", "60"]
    if has_audio:
        pre_args.extend(["-map", "0:a:0?"])
        post_args.extend(["-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-c:a", "aac", "-b:a", "160k"])
    else:
        post_args.append("-an")

    render_path = out_dir / f"{clip_id}_vertical_9x16.mp4"
    encoder_used = run_ffmpeg_with_nvenc_fallback(
        ffmpeg_bin=ffmpeg_bin,
        pre_encoder_args=pre_args,
        post_encoder_args=post_args,
        out_path=render_path,
        cwd=out_dir,
    )

    return {
        "clipId": clip_id,
        "renderPath": str(render_path),
        "subtitleAssPath": str(ass_full_path) if ass_full_path else None,
        "encoderUsed": encoder_used,
        "durationSec": duration_sec,
        "sizeBytes": render_path.stat().st_size,
    }
