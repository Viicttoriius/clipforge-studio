"""Análisis vectorizado de energía vocal RMS, silencios/pausas BRB y waveform con NumPy + SciPy."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
from scipy.io import wavfile
from scipy.ndimage import uniform_filter1d


def analyze_audio_signals(
    *,
    wav_path: str,
    bucket_sec: float = 1.0,
    waveform_points: int = 800,
    min_silence_sec: float = 4.0,
    silence_dbfs_threshold: float = -42.0,
) -> dict[str, Any]:
    path = Path(wav_path).resolve()
    if not path.is_file():
        raise FileNotFoundError(f"Archivo WAV no encontrado: {path}")

    sample_rate, data = wavfile.read(str(path), mmap=True)
    if data.ndim > 1:
        mono = data[:, 0].astype(np.float32) / 32768.0
    elif data.dtype == np.int16:
        mono = data.astype(np.float32) / 32768.0
    else:
        mono = data.astype(np.float32)

    total_samples = int(mono.shape[0])
    if total_samples == 0 or sample_rate <= 0:
        return {
            "durationSec": 0.0,
            "bucketSec": bucket_sec,
            "rmsNorm": [],
            "dbfs": [],
            "waveform": [],
            "silences": [],
        }

    duration_sec = round(total_samples / float(sample_rate), 3)

    # 1) Energía RMS por ventana de `bucket_sec` segundos
    samples_per_bucket = max(1, int(round(sample_rate * bucket_sec)))
    n_buckets = int(np.ceil(total_samples / samples_per_bucket))
    pad_len = n_buckets * samples_per_bucket - total_samples
    padded = np.pad(mono, (0, pad_len), mode="constant") if pad_len > 0 else mono
    frames = padded.reshape(n_buckets, samples_per_bucket)

    rms = np.sqrt(np.mean(np.square(frames, dtype=np.float32), axis=1) + 1e-12)
    dbfs = 20.0 * np.log10(np.maximum(rms, 1e-5))

    # Suavizado ligero (3 buckets) con SciPy para evitar clicks aislados de teclado/micrófono
    smoothed_rms = uniform_filter1d(rms.astype(np.float64), size=min(3, n_buckets), mode="nearest")

    # Normalización robusta 0..1 sobre tramos activos (mediana + MAD → inmune al volumen base del streamer)
    active_mask = dbfs > (silence_dbfs_threshold - 6.0)
    ref_vals = smoothed_rms[active_mask] if np.any(active_mask) else smoothed_rms
    median = float(np.median(ref_vals))
    p98 = float(np.percentile(ref_vals, 98)) if ref_vals.size > 1 else max(median + 1e-4, 1e-4)
    denom = max(p98 - median * 0.5, 1e-4)
    rms_norm = np.clip((smoothed_rms - median * 0.5) / denom, 0.0, 1.0)

    # 2) Detección de intervalos continuos de silencio / pantallas BRB
    is_silent = dbfs < silence_dbfs_threshold
    silences: list[dict[str, float]] = []
    run_start: int | None = None
    for idx, silent in enumerate(is_silent.tolist()):
        if silent and run_start is None:
            run_start = idx
        elif not silent and run_start is not None:
            dur = (idx - run_start) * bucket_sec
            if dur >= min_silence_sec:
                silences.append(
                    {
                        "startSec": round(run_start * bucket_sec, 3),
                        "endSec": round(min(duration_sec, idx * bucket_sec), 3),
                        "durationSec": round(dur, 3),
                    }
                )
            run_start = None
    if run_start is not None:
        dur = (n_buckets - run_start) * bucket_sec
        if dur >= min_silence_sec:
            silences.append(
                {
                    "startSec": round(run_start * bucket_sec, 3),
                    "endSec": duration_sec,
                    "durationSec": round(dur, 3),
                }
            )

    # 3) Waveform compacta (picos de amplitud absoluta) para el timeline de la UI
    n_wave = max(32, min(waveform_points, total_samples))
    wave_step = max(1, total_samples // n_wave)
    trimmed = np.abs(mono[: n_wave * wave_step]).reshape(n_wave, wave_step)
    peaks = np.percentile(trimmed, 95, axis=1)
    max_peak = float(np.max(peaks)) or 1.0
    waveform = np.clip(peaks / max_peak, 0.0, 1.0)

    return {
        "durationSec": duration_sec,
        "bucketSec": bucket_sec,
        "rmsNorm": [round(float(x), 4) for x in rms_norm.tolist()],
        "dbfs": [round(float(x), 2) for x in dbfs.tolist()],
        "waveform": [round(float(x), 3) for x in waveform.tolist()],
        "silences": silences,
    }
