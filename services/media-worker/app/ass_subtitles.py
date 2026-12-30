"""Generador de subtítulos dinámicos palabra por palabra en formato SubStation Alpha v4+ (.ass)."""

from __future__ import annotations

from pathlib import Path
from typing import Any


def hex_to_ass_bgr(hex_color: str, alpha_hex: str = "00") -> str:
    """Convierte `#RRGGBB` al formato ASS `&HAABBGGRR`."""
    clean = hex_color.strip().lstrip("#")
    if len(clean) != 6:
        clean = "FFFFFF"
    rr, gg, bb = clean[0:2].upper(), clean[2:4].upper(), clean[4:6].upper()
    return f"&H{alpha_hex}{bb}{gg}{rr}"


def format_ass_time(seconds: float) -> str:
    """Formato temporal ASS `H:MM:SS.cc` (centésimas)."""
    clamped = max(0.0, float(seconds))
    total_cs = int(round(clamped * 100))
    cs = total_cs % 100
    total_sec = total_cs // 100
    s = total_sec % 60
    total_min = total_sec // 60
    m = total_min % 60
    h = total_min // 60
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def escape_ass_text(text: str) -> str:
    return text.replace("\\", r"\\").replace("{", "(").replace("}", ")").replace("\n", " ").strip()


def build_word_by_word_ass(
    *,
    words: list[dict[str, Any]],
    clip_start_sec: float,
    clip_end_sec: float,
    style: dict[str, Any],
    out_ass_path: Path,
    canvas_width: int = 1080,
    canvas_height: int = 1920,
) -> Path:
    """
    Construye un archivo `.ass` con resaltado palabra por palabra (karaoke NLE):
    - Agrupa las palabras en golpes visuales de `wordsPerLine` (cortando en puntuación fuerte o pausas > 0.65s).
    - Resalta cada palabra activa con `highlightColor` + ligero pop `108%` (`\\fscx108\\fscy108`).
    """
    font_family = str(style.get("fontFamily") or "Arial Black")
    font_size = int(style.get("fontSize") or 84)
    primary_ass = hex_to_ass_bgr(str(style.get("primaryColor") or "#FFFFFF"))
    highlight_ass = hex_to_ass_bgr(str(style.get("highlightColor") or "#FFD60A"))
    outline_ass = hex_to_ass_bgr(str(style.get("outlineColor") or "#000000"))
    shadow_ass = hex_to_ass_bgr("#000000", alpha_hex="64")
    outline_width = float(style.get("outlineWidth") if style.get("outlineWidth") is not None else 6.0)
    words_per_line = max(1, min(8, int(style.get("wordsPerLine") or 3)))
    uppercase = bool(style.get("uppercase", True))
    vertical_pos = float(style.get("verticalPosition") if style.get("verticalPosition") is not None else 0.72)

    pos_x = canvas_width // 2
    pos_y = max(120, min(canvas_height - 120, int(round(canvas_height * vertical_pos))))
    clip_dur = max(0.2, clip_end_sec - clip_start_sec)

    # 1) Normalizar timestamps relativos al inicio del clip [0, clip_dur]
    rel_words: list[dict[str, Any]] = []
    for raw in words:
        txt = escape_ass_text(str(raw.get("word") or ""))
        if not txt:
            continue
        if uppercase:
            txt = txt.upper()
        w_start = float(raw.get("start", 0.0))
        w_end = float(raw.get("end", w_start + 0.25))
        # Soportar tanto timestamps absolutos del VOD como ya relativizados a 0
        if w_start >= clip_start_sec - 0.05 and clip_start_sec > 0.5:
            w_start -= clip_start_sec
            w_end -= clip_start_sec
        w_start = max(0.0, min(clip_dur, w_start))
        w_end = max(w_start + 0.08, min(clip_dur, w_end))
        if w_start >= clip_dur:
            continue
        rel_words.append({"start": w_start, "end": w_end, "word": txt})

    # 2) Agrupar en frases cortas de `words_per_line`
    chunks: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    for w in rel_words:
        if current:
            gap = float(w["start"]) - float(current[-1]["end"])
            prev_word = str(current[-1]["word"])
            ends_sentence = prev_word.endswith((".", "!", "?", "¡", "¿"))
            if len(current) >= words_per_line or gap > 0.65 or ends_sentence:
                chunks.append(current)
                current = []
        current.append(w)
    if current:
        chunks.append(current)

    header = f"""[Script Info]
Title: ClipForge Studio Dynamic Subtitles
ScriptType: v4.00+
PlayResX: {canvas_width}
PlayResY: {canvas_height}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{font_family},{font_size},{primary_ass},{highlight_ass},{outline_ass},{shadow_ass},-1,0,0,0,100,100,1,0,1,{outline_width:.1f},3.0,5,60,60,60,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    events: list[str] = []
    for chunk in chunks:
        for idx, active_w in enumerate(chunk):
            ev_start = float(active_w["start"])
            if idx + 1 < len(chunk):
                ev_end = max(ev_start + 0.06, float(chunk[idx + 1]["start"]))
            else:
                ev_end = max(ev_start + 0.12, min(clip_dur, float(active_w["end"]) + 0.15))

            parts: list[str] = []
            for j, token in enumerate(chunk):
                if j == idx:
                    parts.append(
                        f"{{\\1c{highlight_ass}\\fscx108\\fscy108}}{token['word']}"
                        f"{{\\1c{primary_ass}\\fscx100\\fscy100}}"
                    )
                else:
                    parts.append(str(token["word"]))

            line_text = f"{{\\an5\\pos({pos_x},{pos_y})}}" + " ".join(parts)
            events.append(
                f"Dialogue: 0,{format_ass_time(ev_start)},{format_ass_time(ev_end)},Default,,0,0,0,,{line_text}"
            )

    out_ass_path.parent.mkdir(parents=True, exist_ok=True)
    out_ass_path.write_text(header + "\n".join(events) + "\n", encoding="utf-8-sig")
    return out_ass_path
