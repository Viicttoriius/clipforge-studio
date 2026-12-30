"""ClipForge Studio — Media Worker FastAPI (Fase 3 operativa: ASR + Hype DSP + Verticales 9:16 ASS + Longform 16:9)."""

from __future__ import annotations

import asyncio
import importlib.util
import platform
from typing import Any, Literal

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .asr import WhisperEngine, whisper_engine
from .audio_ingest import ingest_audio_phase1
from .chat_ingest import ingest_chat_phase1, live_chat_manager
from .longform_builder import extract_candidate_thumbnails, render_longform_video
from .signal_analysis import analyze_audio_signals
from .tooling import resolve_tool
from .vertical_renderer import render_vertical_clip

WORKER_VERSION = "0.3.0"

app = FastAPI(title="ClipForge Media Worker", version=WORKER_VERSION)


def _has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


class AudioIngestBody(BaseModel):
    vod_id: str
    output_dir: str
    source_url: str | None = None
    local_path: str | None = None
    ffmpeg_path: str | None = None
    yt_dlp_path: str | None = None


class ChatIngestBody(BaseModel):
    vod_id: str
    platform: Literal["twitch", "kick", "local"]
    external_id: str
    output_dir: str
    source_url: str | None = None
    existing_jsonl_path: str | None = None
    twitch_downloader_path: str | None = None
    yt_dlp_path: str | None = None


class SignalAnalysisBody(BaseModel):
    wav_path: str
    bucket_sec: float = Field(default=1.0, gt=0.2, le=10.0)
    waveform_points: int = Field(default=800, ge=64, le=4000)
    min_silence_sec: float = Field(default=4.0, ge=1.0, le=120.0)


class TranscribeBody(BaseModel):
    audio_path: str
    model_size: str = Field(default="small")
    language: str | None = None


class ChatListenerStartBody(BaseModel):
    platform: Literal["twitch", "kick"]
    channel: str = Field(min_length=1, max_length=80)
    output_jsonl_path: str


class ChatListenerStopBody(BaseModel):
    session_id: str


class RenderVerticalBody(BaseModel):
    clip_id: str
    start_sec: float = Field(ge=0.0)
    end_sec: float = Field(gt=0.0)
    layout: dict[str, Any]
    words: list[dict[str, Any]] = Field(default_factory=list)
    burn_subtitles: bool = True
    output_dir: str
    local_path: str | None = None
    source_url: str | None = None
    ffmpeg_path: str | None = None
    yt_dlp_path: str | None = None


class ExtractThumbnailsBody(BaseModel):
    vod_id: str
    timestamps_sec: list[float] = Field(min_length=1, max_length=10)
    output_dir: str
    local_path: str | None = None
    source_url: str | None = None
    ffmpeg_path: str | None = None
    yt_dlp_path: str | None = None


class RenderLongformBody(BaseModel):
    vod_id: str
    intervals: list[dict[str, Any]] = Field(min_length=1)
    output_dir: str
    local_path: str | None = None
    source_url: str | None = None
    ffmpeg_path: str | None = None
    yt_dlp_path: str | None = None


@app.get("/health")
def get_health() -> dict[str, object]:
    return {
        "status": "ok",
        "version": WORKER_VERSION,
        "python": platform.python_version(),
        "fasterWhisper": _has_module("faster_whisper"),
        "cudaAvailable": WhisperEngine.cuda_available(),
        "scipy": _has_module("scipy"),
        "numpy": _has_module("numpy"),
        "pyav": _has_module("av"),
        "ytDlpModule": _has_module("yt_dlp"),
        "ffmpegInPath": resolve_tool(None, ["ffmpeg"]) is not None,
    }


@app.post("/phase1/ingest-audio")
async def ep_ingest_audio(body: AudioIngestBody) -> dict[str, object]:
    try:
        return await asyncio.to_thread(
            ingest_audio_phase1,
            vod_id=body.vod_id,
            output_dir=body.output_dir,
            local_path=body.local_path,
            source_url=body.source_url,
            ffmpeg_path=body.ffmpeg_path,
            yt_dlp_path=body.yt_dlp_path,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/phase1/ingest-chat")
async def ep_ingest_chat(body: ChatIngestBody) -> dict[str, object]:
    try:
        return await asyncio.to_thread(
            ingest_chat_phase1,
            vod_id=body.vod_id,
            platform=body.platform,
            external_id=body.external_id,
            output_dir=body.output_dir,
            source_url=body.source_url,
            existing_jsonl_path=body.existing_jsonl_path,
            twitch_downloader_path=body.twitch_downloader_path,
            yt_dlp_path=body.yt_dlp_path,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/phase1/analyze-signals")
async def ep_analyze_signals(body: SignalAnalysisBody) -> dict[str, object]:
    try:
        return await asyncio.to_thread(
            analyze_audio_signals,
            wav_path=body.wav_path,
            bucket_sec=body.bucket_sec,
            waveform_points=body.waveform_points,
            min_silence_sec=body.min_silence_sec,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/phase1/transcribe")
async def ep_transcribe(body: TranscribeBody) -> dict[str, object]:
    try:
        return await asyncio.to_thread(
            whisper_engine.transcribe,
            audio_path=body.audio_path,
            model_size=body.model_size,
            language=body.language,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/phase2/render-vertical")
async def ep_render_vertical(body: RenderVerticalBody) -> dict[str, object]:
    try:
        return await asyncio.to_thread(
            render_vertical_clip,
            clip_id=body.clip_id,
            start_sec=body.start_sec,
            end_sec=body.end_sec,
            layout=body.layout,
            words=body.words,
            burn_subtitles=body.burn_subtitles,
            output_dir=body.output_dir,
            local_path=body.local_path,
            source_url=body.source_url,
            ffmpeg_path=body.ffmpeg_path,
            yt_dlp_path=body.yt_dlp_path,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/phase2/extract-thumbnails")
async def ep_extract_thumbnails(body: ExtractThumbnailsBody) -> dict[str, object]:
    try:
        return await asyncio.to_thread(
            extract_candidate_thumbnails,
            vod_id=body.vod_id,
            timestamps_sec=body.timestamps_sec,
            output_dir=body.output_dir,
            local_path=body.local_path,
            source_url=body.source_url,
            ffmpeg_path=body.ffmpeg_path,
            yt_dlp_path=body.yt_dlp_path,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/phase2/render-longform")
async def ep_render_longform(body: RenderLongformBody) -> dict[str, object]:
    try:
        return await asyncio.to_thread(
            render_longform_video,
            vod_id=body.vod_id,
            intervals=body.intervals,
            output_dir=body.output_dir,
            local_path=body.local_path,
            source_url=body.source_url,
            ffmpeg_path=body.ffmpeg_path,
            yt_dlp_path=body.yt_dlp_path,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/chat-listener/status")
async def ep_chat_status() -> dict[str, object]:
    return {"sessions": live_chat_manager.list_active()}


@app.post("/chat-listener/start")
async def ep_chat_start(body: ChatListenerStartBody) -> dict[str, object]:
    try:
        return await live_chat_manager.start(
            platform=body.platform,
            channel=body.channel,
            output_jsonl_path=body.output_jsonl_path,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/chat-listener/stop")
async def ep_chat_stop(body: ChatListenerStopBody) -> dict[str, object]:
    stopped = await live_chat_manager.stop(body.session_id)
    if not stopped:
        raise HTTPException(status_code=404, detail="Sesión de listener no encontrada")
    return stopped
