import type {
  LiveChatSession,
  LongformInterval,
  PlatformSource,
  SceneTemplateLayout,
  SilenceInterval,
  SubtitleWord,
  TranscriptWord,
} from "@clipforge/shared";
import type { SettingsRepository } from "../db/repositories/settings.js";

export interface WorkerAudioIngestResult {
  vodId: string;
  mode: "local_extract" | "remote_audio_only";
  wavPath: string;
  previewAudioPath: string | null;
  wavSizeBytes: number;
  durationSec: number;
}

export interface WorkerChatIngestResult {
  available: boolean;
  source: string;
  chatPath: string | null;
  messageCount: number;
}

export interface WorkerSignalAnalysisResult {
  durationSec: number;
  bucketSec: number;
  rmsNorm: number[];
  dbfs: number[];
  waveform: number[];
  silences: SilenceInterval[];
}

export interface WorkerTranscribeResult {
  device: string;
  computeType: string;
  modelSize: string;
  language: string;
  languageProbability: number;
  durationSec: number;
  segmentCount: number;
  segments: {
    startSec: number;
    endSec: number;
    text: string;
    words: TranscriptWord[];
  }[];
}

export interface WorkerRenderVerticalResult {
  clipId: string;
  renderPath: string;
  subtitleAssPath: string | null;
  encoderUsed: string;
  durationSec: number;
  sizeBytes: number;
}

export interface WorkerExtractThumbnailsResult {
  vodId: string;
  frames: {
    index: number;
    atSec: number;
    path: string;
    heuristicScore: number;
    heuristicReason: string;
  }[];
}

export interface WorkerRenderLongformResult {
  vodId: string;
  renderPath: string;
  encoderUsed: string;
  durationSec: number;
  sizeBytes: number;
  partsMerged: number;
}

/**
 * Cliente HTTP tipado hacia `services/media-worker` (FastAPI local).
 */
export class MediaWorkerClient {
  constructor(private readonly settings: SettingsRepository) {}

  private baseUrl(): string {
    return this.settings.get("mediaWorker").baseUrl.replace(/\/+$/, "");
  }

  private async post<T>(path: string, body: Record<string, unknown>, timeoutMs: number): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl()}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(
        `No se pudo contactar con Media Worker en ${this.baseUrl()}${path}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // mantener texto crudo abajo
    }
    if (!res.ok) {
      const detail =
        data && typeof data === "object" && "detail" in data
          ? String((data as { detail: unknown }).detail)
          : text.slice(0, 400);
      throw new Error(`Media Worker ${path} respondió HTTP ${res.status}: ${detail}`);
    }
    return data as T;
  }

  ingestAudio(params: {
    vodId: string;
    outputDir: string;
    localPath?: string | null;
    sourceUrl?: string | null;
  }): Promise<WorkerAudioIngestResult> {
    const tools = this.settings.get("tools");
    return this.post<WorkerAudioIngestResult>(
      "/phase1/ingest-audio",
      {
        vod_id: params.vodId,
        output_dir: params.outputDir,
        local_path: params.localPath ?? null,
        source_url: params.sourceUrl ?? null,
        ffmpeg_path: tools.ffmpeg,
        yt_dlp_path: tools.ytDlp,
      },
      60 * 60_000,
    );
  }

  ingestChat(params: {
    vodId: string;
    platform: PlatformSource;
    externalId: string;
    outputDir: string;
    sourceUrl?: string | null;
    existingJsonlPath?: string | null;
  }): Promise<WorkerChatIngestResult> {
    const tools = this.settings.get("tools");
    return this.post<WorkerChatIngestResult>(
      "/phase1/ingest-chat",
      {
        vod_id: params.vodId,
        platform: params.platform,
        external_id: params.externalId,
        output_dir: params.outputDir,
        source_url: params.sourceUrl ?? null,
        existing_jsonl_path: params.existingJsonlPath ?? null,
        twitch_downloader_path: tools.twitchDownloader,
        yt_dlp_path: tools.ytDlp,
      },
      20 * 60_000,
    );
  }

  analyzeSignals(wavPath: string): Promise<WorkerSignalAnalysisResult> {
    return this.post<WorkerSignalAnalysisResult>(
      "/phase1/analyze-signals",
      {
        wav_path: wavPath,
        bucket_sec: 1.0,
        waveform_points: 800,
        min_silence_sec: 4.0,
      },
      5 * 60_000,
    );
  }

  transcribe(audioPath: string): Promise<WorkerTranscribeResult> {
    const cfg = this.settings.get("mediaWorker");
    return this.post<WorkerTranscribeResult>(
      "/phase1/transcribe",
      {
        audio_path: audioPath,
        model_size: cfg.whisperModel,
        language: cfg.whisperLanguage,
      },
      2 * 60 * 60_000,
    );
  }

  async listLiveChatSessions(): Promise<LiveChatSession[]> {
    const res = await fetch(`${this.baseUrl()}/chat-listener/status`, {
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { sessions?: LiveChatSession[] };
    return data.sessions ?? [];
  }

  startLiveChat(platform: "twitch" | "kick", channel: string, outputJsonlPath: string): Promise<LiveChatSession> {
    return this.post<LiveChatSession>(
      "/chat-listener/start",
      { platform, channel, output_jsonl_path: outputJsonlPath },
      15_000,
    );
  }

  stopLiveChat(sessionId: string): Promise<LiveChatSession> {
    return this.post<LiveChatSession>("/chat-listener/stop", { session_id: sessionId }, 10_000);
  }

  renderVertical(params: {
    clipId: string;
    startSec: number;
    endSec: number;
    layout: SceneTemplateLayout;
    words: SubtitleWord[];
    burnSubtitles: boolean;
    outputDir: string;
    localPath?: string | null;
    sourceUrl?: string | null;
  }): Promise<WorkerRenderVerticalResult> {
    const tools = this.settings.get("tools");
    return this.post<WorkerRenderVerticalResult>(
      "/phase2/render-vertical",
      {
        clip_id: params.clipId,
        start_sec: params.startSec,
        end_sec: params.endSec,
        layout: params.layout,
        words: params.words,
        burn_subtitles: params.burnSubtitles,
        output_dir: params.outputDir,
        local_path: params.localPath ?? null,
        source_url: params.sourceUrl ?? null,
        ffmpeg_path: tools.ffmpeg,
        yt_dlp_path: tools.ytDlp,
      },
      45 * 60_000,
    );
  }

  extractThumbnails(params: {
    vodId: string;
    timestampsSec: number[];
    outputDir: string;
    localPath?: string | null;
    sourceUrl?: string | null;
  }): Promise<WorkerExtractThumbnailsResult> {
    const tools = this.settings.get("tools");
    return this.post<WorkerExtractThumbnailsResult>(
      "/phase2/extract-thumbnails",
      {
        vod_id: params.vodId,
        timestamps_sec: params.timestampsSec,
        output_dir: params.outputDir,
        local_path: params.localPath ?? null,
        source_url: params.sourceUrl ?? null,
        ffmpeg_path: tools.ffmpeg,
        yt_dlp_path: tools.ytDlp,
      },
      15 * 60_000,
    );
  }

  renderLongform(params: {
    vodId: string;
    intervals: LongformInterval[];
    outputDir: string;
    localPath?: string | null;
    sourceUrl?: string | null;
  }): Promise<WorkerRenderLongformResult> {
    const tools = this.settings.get("tools");
    return this.post<WorkerRenderLongformResult>(
      "/phase2/render-longform",
      {
        vod_id: params.vodId,
        intervals: params.intervals,
        output_dir: params.outputDir,
        local_path: params.localPath ?? null,
        source_url: params.sourceUrl ?? null,
        ffmpeg_path: tools.ffmpeg,
        yt_dlp_path: tools.ytDlp,
      },
      2 * 60 * 60_000,
    );
  }
}
