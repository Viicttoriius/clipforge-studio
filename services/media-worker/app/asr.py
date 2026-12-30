"""Transcripción palabra por palabra con faster-whisper (CUDA float16 con fallback automático a CPU int8)."""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

import ctranslate2
from faster_whisper import WhisperModel


class WhisperEngine:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._cached_key: tuple[str, str, str] | None = None
        self._model: WhisperModel | None = None

    @staticmethod
    def cuda_available() -> bool:
        try:
            return ctranslate2.get_cuda_device_count() > 0
        except Exception:
            return False

    def _load(self, model_size: str, device: str, compute_type: str) -> WhisperModel:
        key = (model_size, device, compute_type)
        if self._model is not None and self._cached_key == key:
            return self._model
        cpu_threads = max(2, min(8, (os.cpu_count() or 4) // 2))
        model = WhisperModel(
            model_size,
            device=device,
            compute_type=compute_type,
            cpu_threads=cpu_threads,
        )
        self._model = model
        self._cached_key = key
        return model

    def transcribe(
        self,
        *,
        audio_path: str,
        model_size: str = "small",
        language: str | None = None,
    ) -> dict[str, Any]:
        wav = Path(audio_path).resolve()
        if not wav.is_file():
            raise FileNotFoundError(f"Audio no encontrado para transcribir: {wav}")

        with self._lock:
            prefer_cuda = self.cuda_available()
            attempts: list[tuple[str, str]] = (
                [("cuda", "float16"), ("cpu", "int8")] if prefer_cuda else [("cpu", "int8")]
            )

            last_err: Exception | None = None
            for device, compute_type in attempts:
                try:
                    model = self._load(model_size, device, compute_type)
                    segments_iter, info = model.transcribe(
                        str(wav),
                        language=language if language and language != "auto" else None,
                        beam_size=3,
                        vad_filter=True,
                        vad_parameters={"min_silence_duration_ms": 600},
                        word_timestamps=True,
                        condition_on_previous_text=False,
                    )

                    segments_out: list[dict[str, Any]] = []
                    for seg in segments_iter:
                        text = (seg.text or "").strip()
                        if not text:
                            continue
                        words_out: list[dict[str, Any]] = []
                        for w in seg.words or []:
                            w_txt = (w.word or "").strip()
                            if not w_txt:
                                continue
                            words_out.append(
                                {
                                    "start": round(float(w.start), 3),
                                    "end": round(max(float(w.start), float(w.end)), 3),
                                    "word": w_txt,
                                    "confidence": round(float(w.probability), 3),
                                }
                            )
                        segments_out.append(
                            {
                                "startSec": round(float(seg.start), 3),
                                "endSec": round(max(float(seg.start), float(seg.end)), 3),
                                "text": text,
                                "words": words_out,
                            }
                        )

                    return {
                        "device": device,
                        "computeType": compute_type,
                        "modelSize": model_size,
                        "language": info.language,
                        "languageProbability": round(float(info.language_probability), 3),
                        "durationSec": round(float(info.duration), 3),
                        "segmentCount": len(segments_out),
                        "segments": segments_out,
                    }
                except Exception as exc:  # Fallback automático CUDA → CPU si faltan DLLs cuBLAS/cuDNN
                    last_err = exc
                    self._model = None
                    self._cached_key = None
                    continue

            raise RuntimeError(f"Fallo en faster-whisper: {last_err}")


whisper_engine = WhisperEngine()
