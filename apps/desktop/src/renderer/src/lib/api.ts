import {
  API_DEFAULT_PORT,
  type AIRequest,
  type AIResponse,
  type AIProviderSettings,
  type AIUsageLog,
  type AIUsageSummary,
  type ApproveAndSchedule,
  type ApproveLongformPublish,
  type ClipCandidate,
  type ClipTrim,
  type ClipUpdate,
  type HealthReport,
  type HypeWindow,
  type Job,
  type LiveChatSession,
  type PlatformConnectionPublic,
  type PlatformOAuthConfigInput,
  type PlatformSource,
  type PublicSettings,
  type PublishJob,
  type PublishPlatformId,
  type RegisterLocalVod,
  type RenderVerticalRequest,
  type SceneTemplate,
  type SceneTemplateCreate,
  type SceneTemplateUpdate,
  type TranscriptSegment,
  type TypedSettingsPatch,
  type Vod,
  type VodLongformProject,
  type VodPipelineStatus,
  type VodTimeline,
} from "@clipforge/shared";
import type { ClipForgeDesktopBridge } from "../../../preload/bridge.js";

declare global {
  interface Window {
    clipforge?: ClipForgeDesktopBridge;
  }
}

export function getApiBaseUrl(): string {
  return window.clipforge?.apiBaseUrl ?? `http://127.0.0.1:${API_DEFAULT_PORT}`;
}

export function getWsUrl(): string {
  return getApiBaseUrl().replace(/^http/, "ws") + "/ws";
}

export async function openExternalUrl(url: string): Promise<void> {
  if (window.clipforge?.openExternal) {
    await window.clipforge.openExternal(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  const text = await res.text();
  const payload = text ? (JSON.parse(text) as unknown) : null;

  if (!res.ok) {
    const errObj = payload as { message?: string; error?: string } | null;
    throw new Error(errObj?.message ?? errObj?.error ?? `HTTP ${res.status}`);
  }
  return payload as T;
}

export const api = {
  getHealth: (cached = false) => request<HealthReport>(`/api/health${cached ? "?cached=1" : ""}`),

  getSettings: () => request<PublicSettings>("/api/settings"),
  patchSettings: (patch: TypedSettingsPatch) =>
    request<PublicSettings>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }),

  listVods: (params: { platform?: PlatformSource; status?: VodPipelineStatus; search?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.platform) qs.set("platform", params.platform);
    if (params.status) qs.set("status", params.status);
    if (params.search?.trim()) qs.set("search", params.search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ items: Vod[]; total: number }>(`/api/vods${suffix}`);
  },

  registerLocalFile: (input: RegisterLocalVod) =>
    request<Vod>("/api/vods/local/file", { method: "POST", body: JSON.stringify(input) }),

  scanLocalFolder: (folder?: string, channel?: string) =>
    request<{ scanned: number; registered: Vod[] }>("/api/vods/local/scan", {
      method: "POST",
      body: JSON.stringify({ ...(folder ? { folder } : {}), ...(channel ? { channel } : {}) }),
    }),

  importVodUrl: (url: string, game?: string) =>
    request<Vod>("/api/vods/import-url", {
      method: "POST",
      body: JSON.stringify({ url, game: game?.trim() || null }),
    }),

  syncTwitch: (channelLogin?: string, limit = 20) =>
    request<{ items: Vod[]; total: number }>("/api/vods/sync/twitch", {
      method: "POST",
      body: JSON.stringify({ ...(channelLogin ? { channelLogin } : {}), limit }),
    }),

  syncKick: (channelSlug?: string, limit = 15) =>
    request<{ items: Vod[]; total: number }>("/api/vods/sync/kick", {
      method: "POST",
      body: JSON.stringify({ ...(channelSlug ? { channelSlug } : {}), limit }),
    }),

  // ── Setup, Cuentas IA & Tienda Ollama (Fase 5) ──
  getCopilotModels: () =>
    request<{
      enabled: boolean;
      authenticated: boolean;
      login: string | null;
      live: boolean;
      activeTextModel: string | null;
      activeVisionModel: string | null;
      models: {
        id: string;
        name: string;
        vendor: string | null;
        supportsVision: boolean;
        multiplier: number | null;
      }[];
    }>("/api/setup/copilot/models"),

  startCopilotLogin: () =>
    request<{
      mode: "device-code" | "open-url" | "already-authenticated";
      userCode?: string;
      verificationUri?: string;
      url?: string;
      expiresIn?: number;
      login?: string | null;
    }>("/api/setup/copilot/login", { method: "POST", body: JSON.stringify({}) }),

  openCopilotTerminalLogin: () =>
    request<{ launched: boolean; detail: string }>("/api/setup/copilot/terminal-login", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  logoutCopilot: () =>
    request<{ ok: boolean }>("/api/setup/copilot/logout", { method: "POST", body: JSON.stringify({}) }),

  getAntigravityStatus: () =>
    request<{
      installed: boolean;
      bin: string | null;
      authenticated: boolean;
      version?: string | null;
      enabled: boolean;
      activeModel: string | null;
      activeEffort: "low" | "medium" | "high" | "xhigh" | "max" | null;
      minQuotaPercent: number;
      liveModels: boolean;
      models: { id: string; name: string; group: "gemini" | "third_party" }[];
      groups: {
        name: string;
        lowestPct: number;
        buckets: { id: string; name: string; window: string; remainingPct: number; resetTime: string | null }[];
      }[];
      downloadUrl: string;
    }>("/api/setup/antigravity/status"),

  openAntigravityLogin: () =>
    request<{ launched: boolean; detail: string }>("/api/setup/antigravity/login", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  getOllamaCatalog: () =>
    request<{
      binaryInstalled: boolean;
      binaryPath: string | null;
      daemonRunning: boolean;
      baseUrl: string;
      activeTextModel: string;
      activeVisionModel: string;
      installedModels: { name: string; sizeBytes: number; modifiedAt: string | null }[];
      recommended: {
        id: string;
        title: string;
        role: "text" | "vision";
        sizeLabel: string;
        badge: string;
        description: string;
      }[];
    }>("/api/setup/ollama/catalog"),

  startOllamaDaemon: () =>
    request<{ running: boolean; detail: string }>("/api/setup/ollama/start", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  pullOllamaModel: (model: string, setAsDefaultFor?: "text" | "vision") =>
    request<Job>("/api/setup/ollama/pull", {
      method: "POST",
      body: JSON.stringify({ model, ...(setAsDefaultFor ? { setAsDefaultFor } : {}) }),
    }),

  deleteOllamaModel: (model: string) =>
    request<{ deleted: boolean }>(`/api/setup/ollama/models/${encodeURIComponent(model)}`, {
      method: "DELETE",
    }),

  installTool: (toolId: "ffmpeg" | "yt_dlp" | "twitch_downloader" | "ollama" | "copilot") =>
    request<Job>("/api/setup/install-tool", {
      method: "POST",
      body: JSON.stringify({ toolId }),
    }),

  enqueueIngest: (vodId: string) =>
    request<{ vod: Vod; job: Job }>(`/api/vods/${encodeURIComponent(vodId)}/enqueue-ingest`, { method: "POST" }),

  rerunVodAi: (vodId: string) =>
    request<{ clips: ClipCandidate[]; usedAi: boolean; warning: string | null }>(
      `/api/vods/${encodeURIComponent(vodId)}/rerun-ai`,
      { method: "POST" },
    ),

  getVodTimeline: (vodId: string) =>
    request<{
      vod: Vod;
      timeline: VodTimeline | null;
      hypeWindows: HypeWindow[];
      clips: ClipCandidate[];
      segments: TranscriptSegment[];
      mediaKind: "video" | "audio" | null;
    }>(`/api/vods/${encodeURIComponent(vodId)}/timeline`),

  getVodStreamUrl: (vodId: string) => `${getApiBaseUrl()}/api/vods/${encodeURIComponent(vodId)}/stream`,

  deleteVod: (vodId: string) =>
    request<{ deleted: boolean }>(`/api/vods/${encodeURIComponent(vodId)}`, { method: "DELETE" }),

  getAiUsage: (hours = 24) =>
    request<{
      sinceHours: number;
      summary: AIUsageSummary[];
      recent: AIUsageLog[];
      routing: AIProviderSettings;
    }>(`/api/ai/usage?hours=${hours}`),

  executeAi: <T = unknown>(req: AIRequest) =>
    request<AIResponse<T>>("/api/ai/execute", { method: "POST", body: JSON.stringify(req) }),

  listTemplates: () => request<{ items: SceneTemplate[] }>("/api/templates"),

  createTemplate: (body: SceneTemplateCreate) =>
    request<SceneTemplate>("/api/templates", { method: "POST", body: JSON.stringify(body) }),

  updateTemplate: (id: string, patch: SceneTemplateUpdate) =>
    request<SceneTemplate>(`/api/templates/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteTemplate: (id: string) =>
    request<{ deleted: boolean }>(`/api/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listClips: (vodId?: string) =>
    request<{ items: ClipCandidate[] }>(`/api/clips${vodId ? `?vodId=${encodeURIComponent(vodId)}` : ""}`),

  trimClip: (clipId: string, delta: ClipTrim) =>
    request<ClipCandidate>(`/api/clips/${encodeURIComponent(clipId)}/trim`, {
      method: "POST",
      body: JSON.stringify(delta),
    }),

  updateClip: (clipId: string, patch: ClipUpdate) =>
    request<ClipCandidate>(`/api/clips/${encodeURIComponent(clipId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  renderVerticalClip: (clipId: string, body: RenderVerticalRequest = {}) =>
    request<{ clip: ClipCandidate; encoderUsed: string; sizeBytes: number }>(
      `/api/clips/${encodeURIComponent(clipId)}/render-vertical`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  getClipRenderStreamUrl: (clipId: string, cacheBust?: string) =>
    `${getApiBaseUrl()}/api/clips/${encodeURIComponent(clipId)}/stream-render${cacheBust ? `?v=${encodeURIComponent(cacheBust)}` : ""}`,

  getLongform: (vodId: string) =>
    request<{ project: VodLongformProject | null }>(`/api/vods/${encodeURIComponent(vodId)}/longform`),

  planLongform: (vodId: string, minSilenceCutSec = 5) =>
    request<{ project: VodLongformProject }>(`/api/vods/${encodeURIComponent(vodId)}/longform/plan`, {
      method: "POST",
      body: JSON.stringify({ minSilenceCutSec }),
    }),

  selectLongformThumbnail: (vodId: string, index: number) =>
    request<{ project: VodLongformProject }>(`/api/vods/${encodeURIComponent(vodId)}/longform/thumbnail`, {
      method: "PATCH",
      body: JSON.stringify({ index }),
    }),

  renderLongform: (vodId: string) =>
    request<{ project: VodLongformProject }>(`/api/vods/${encodeURIComponent(vodId)}/longform/render`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  getLongformThumbnailUrl: (vodId: string, idx: number, cacheBust?: string) =>
    `${getApiBaseUrl()}/api/vods/${encodeURIComponent(vodId)}/longform/thumbnails/${idx}${cacheBust ? `?v=${encodeURIComponent(cacheBust)}` : ""}`,

  getLongformStreamUrl: (vodId: string, cacheBust?: string) =>
    `${getApiBaseUrl()}/api/vods/${encodeURIComponent(vodId)}/longform/stream${cacheBust ? `?v=${encodeURIComponent(cacheBust)}` : ""}`,

  listLiveChat: () => request<{ sessions: LiveChatSession[] }>("/api/chat-listener"),

  startLiveChat: (platform: "twitch" | "kick", channel: string, outputFolder?: string) =>
    request<LiveChatSession>("/api/chat-listener/start", {
      method: "POST",
      body: JSON.stringify({ platform, channel, ...(outputFolder ? { outputFolder } : {}) }),
    }),

  stopLiveChat: (sessionId: string) =>
    request<LiveChatSession>("/api/chat-listener/stop", {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    }),

  listPublishJobs: () => request<{ items: PublishJob[] }>("/api/publish-jobs"),

  approvePublish: (body: ApproveAndSchedule) =>
    request<PublishJob>("/api/publish-jobs/approve", { method: "POST", body: JSON.stringify(body) }),

  approveLongformPublish: (body: ApproveLongformPublish) =>
    request<PublishJob>("/api/publish-jobs/approve-longform", { method: "POST", body: JSON.stringify(body) }),

  dispatchPublishJob: (jobId: string, dryRun = false) =>
    request<PublishJob>(`/api/publish-jobs/${encodeURIComponent(jobId)}/dispatch${dryRun ? "?dryRun=1" : ""}`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  cancelPublishJob: (jobId: string) =>
    request<PublishJob>(`/api/publish-jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  listOAuthConnections: () => request<{ items: PlatformConnectionPublic[] }>("/api/oauth/connections"),

  saveOAuthConfig: (platform: PublishPlatformId, body: PlatformOAuthConfigInput) =>
    request<{ items: PlatformConnectionPublic[] }>(`/api/oauth/${platform}/config`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  startOAuthFlow: (platform: PublishPlatformId) =>
    request<{ authorizeUrl: string; redirectUri: string }>(`/api/oauth/${platform}/start`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  disconnectOAuth: (platform: PublishPlatformId, removeClient = false) =>
    request<{ items: PlatformConnectionPublic[] }>(`/api/oauth/${platform}/disconnect`, {
      method: "POST",
      body: JSON.stringify({ removeClient }),
    }),

  listJobs: () => request<{ items: Job[] }>("/api/jobs"),
};
