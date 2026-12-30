import { useCallback, useEffect, useState } from "react";
import type {
  AIProviderId,
  AIRoutingMode,
  AITask,
  AIUsageLog,
  AIUsageSummary,
  HealthCheckResult,
  HealthReport,
  HealthStatus,
  Job,
  PublicSettings,
  ToolPaths,
} from "@clipforge/shared";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  KeyRound,
  LogIn,
  LogOut,
  Play,
  Power,
  RefreshCw,
  Save,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import type { UpdaterState } from "../../../preload/bridge.js";
import { api, openExternalUrl } from "../lib/api.js";
import { formatRelativeDate } from "../lib/format.js";

interface Props {
  health: HealthReport | null;
  onRefreshHealth: () => Promise<void>;
  healthLoading: boolean;
  latestSetupJob: Job | null;
  updater: UpdaterState | null;
}

const STATUS_BADGE: Record<HealthStatus, { label: string; cls: string }> = {
  ok: { label: "LISTO", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" },
  degraded: { label: "OPCIONAL", cls: "bg-amber-500/15 text-amber-300 border-amber-500/30" },
  unauthenticated: { label: "FALTA INICIAR SESIÓN", cls: "bg-orange-500/15 text-orange-200 border-orange-500/30" },
  missing: { label: "NO INSTALADO", cls: "bg-rose-500/15 text-rose-300 border-rose-500/30" },
  error: { label: "REVISAR", cls: "bg-red-500/20 text-red-300 border-red-500/40" },
};

const INSTALLABLE_MAP: Partial<
  Record<HealthCheckResult["id"], "ffmpeg" | "yt_dlp" | "twitch_downloader" | "ollama" | "copilot">
> = {
  ffmpeg: "ffmpeg",
  yt_dlp: "yt_dlp",
  twitch_downloader: "twitch_downloader",
  ollama: "ollama",
  copilot: "copilot",
};

function StatusIcon({ status }: { status: HealthStatus }) {
  switch (status) {
    case "ok":
      return <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />;
    case "degraded":
      return <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />;
    case "unauthenticated":
      return <KeyRound className="h-4 w-4 text-orange-400 shrink-0" />;
    default:
      return <XCircle className="h-4 w-4 text-rose-400 shrink-0" />;
  }
}

const TOOL_FIELD_LABELS: { key: keyof ToolPaths; label: string; placeholder: string }[] = [
  { key: "ffmpeg", label: "FFmpeg ejecutable", placeholder: "Detección automática" },
  { key: "ffprobe", label: "FFprobe ejecutable", placeholder: "Detección automática" },
  { key: "ytDlp", label: "yt-dlp ejecutable", placeholder: "Detección automática" },
  { key: "twitchDownloader", label: "TwitchDownloaderCLI", placeholder: "Auto-instalable arriba en 1 clic" },
  { key: "agy", label: "Antigravity CLI (agy)", placeholder: "Detección automática (~/.gemini/bin)" },
  { key: "copilot", label: "GitHub Copilot CLI", placeholder: "Detección automática" },
];

export function SystemHealthView({ health, onRefreshHealth, healthLoading, latestSetupJob, updater }: Props) {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [toolDraft, setToolDraft] = useState<ToolPaths>({
    ffmpeg: null,
    ffprobe: null,
    ytDlp: null,
    twitchDownloader: null,
    agy: null,
    copilot: null,
  });

  // Estado Login & Modelos GitHub Copilot
  const [copilotDeviceCode, setCopilotDeviceCode] = useState<{
    userCode: string;
    verificationUri: string;
  } | null>(null);
  const [copilotBusy, setCopilotBusy] = useState(false);
  const [copilotCatalog, setCopilotCatalog] = useState<Awaited<ReturnType<typeof api.getCopilotModels>> | null>(null);

  // Estado Google Antigravity
  const [agyStatus, setAgyStatus] = useState<Awaited<ReturnType<typeof api.getAntigravityStatus>> | null>(null);

  // Estado Tienda Ollama
  const [ollamaCatalog, setOllamaCatalog] = useState<Awaited<ReturnType<typeof api.getOllamaCatalog>> | null>(null);
  const [customModelInput, setCustomModelInput] = useState("");
  const [ollamaStarting, setOllamaStarting] = useState(false);

  const [usageSummary, setUsageSummary] = useState<AIUsageSummary[]>([]);
  const [usageRecent, setUsageRecent] = useState<AIUsageLog[]>([]);
  const [savingSettings, setSavingSettings] = useState(false);
  const [smokeRunning, setSmokeRunning] = useState(false);
  const [smokeResult, setSmokeResult] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [s, u, cop, agy, oll] = await Promise.all([
        api.getSettings(),
        api.getAiUsage(24),
        api.getCopilotModels(),
        api.getAntigravityStatus(),
        api.getOllamaCatalog(),
      ]);
      setSettings(s);
      setToolDraft(s.tools);
      setUsageSummary(u.summary);
      setUsageRecent(u.recent.slice(0, 10));
      setCopilotCatalog(cop);
      setAgyStatus(agy);
      setOllamaCatalog(oll);
      setBannerError(null);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Refrescar catálogo cuando termine una descarga de Ollama o instalación de herramienta
  useEffect(() => {
    if (latestSetupJob?.status === "succeeded") {
      void loadAll();
      void onRefreshHealth();
    }
  }, [latestSetupJob?.status, loadAll, onRefreshHealth]);

  const copilotCheck = health?.checks.find((c) => c.id === "copilot");

  useEffect(() => {
    if (copilotCheck?.status === "ok") {
      setCopilotDeviceCode(null);
    }
  }, [copilotCheck?.status]);

  // ── Acciones GitHub Copilot ──
  const handleCopilotLogin = async () => {
    setCopilotBusy(true);
    setBannerError(null);
    try {
      const res = await api.startCopilotLogin();
      if (res.mode === "already-authenticated") {
        setBannerMsg(`Ya has iniciado sesión en GitHub Copilot (${res.login ?? "activo"}).`);
        await onRefreshHealth();
      } else if (res.mode === "device-code" && res.userCode && res.verificationUri) {
        setCopilotDeviceCode({ userCode: res.userCode, verificationUri: res.verificationUri });
        void navigator.clipboard.writeText(res.userCode);
        await openExternalUrl(res.verificationUri);
      } else if (res.url) {
        await openExternalUrl(res.url);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setCopilotBusy(false);
    }
  };

  const handleCopilotTerminal = async () => {
    const res = await api.openCopilotTerminalLogin();
    setBannerMsg(res.detail);
  };

  const handleCopilotLogout = async () => {
    await api.logoutCopilot();
    setBannerMsg("Sesión de GitHub Copilot cerrada.");
    await loadAll();
  };

  // ── Acciones Google Antigravity ──
  const handleAntigravityLogin = async () => {
    if (!agyStatus?.installed) {
      await openExternalUrl("https://antigravity.google");
      return;
    }
    const res = await api.openAntigravityLogin();
    setBannerMsg(res.detail);
  };

  // ── Acciones Ollama ──
  const handleStartOllama = async () => {
    setOllamaStarting(true);
    setBannerError(null);
    try {
      const res = await api.startOllamaDaemon();
      setBannerMsg(res.detail);
      await loadAll();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setOllamaStarting(false);
    }
  };

  const handlePullModel = async (model: string, role?: "text" | "vision") => {
    setBannerError(null);
    try {
      await api.pullOllamaModel(model, role);
      setBannerMsg(`Descargando ${model}... puedes ver el progreso en tiempo real aquí abajo.`);
      setCustomModelInput("");
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUseInstalledModel = async (model: string, role: "text" | "vision") => {
    const patch =
      role === "vision" ? { ai: { ollama: { visionModel: model } } } : { ai: { ollama: { model } } };
    const updated = await api.patchSettings(patch);
    setSettings(updated);
    await loadAll();
    setBannerMsg(`Modelo "${model}" activado para ${role === "vision" ? "visión/miniaturas" : "texto y subtítulos"}.`);
  };

  const handleDeleteModel = async (model: string) => {
    try {
      await api.deleteOllamaModel(model);
      await loadAll();
      setBannerMsg(`Modelo ${model} eliminado del disco.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstallTool = async (toolId: "ffmpeg" | "yt_dlp" | "twitch_downloader" | "ollama" | "copilot") => {
    setBannerError(null);
    try {
      await api.installTool(toolId);
      setBannerMsg(`Instalando ${toolId} automáticamente en segundo plano...`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleModeChange = async (mode: AIRoutingMode) => {
    const updated = await api.patchSettings({ ai: { mode } });
    setSettings(updated);
  };

  const handleTaskPrimaryProvider = async (task: AITask, primary: AIProviderId) => {
    if (!settings) return;
    const currentChain = settings.ai.policy[task] ?? ["copilot", "antigravity", "ollama"];
    const nextChain: AIProviderId[] = [primary, ...currentChain.filter((p) => p !== primary)];
    const updated = await api.patchSettings({
      ai: { policy: { ...settings.ai.policy, [task]: nextChain } },
    });
    setSettings(updated);
    setBannerMsg(`Prioridad actualizada para «${task}»: ${nextChain.join(" → ")}`);
  };

  const handleSaveTools = async () => {
    setSavingSettings(true);
    try {
      const normalized: ToolPaths = {
        ffmpeg: toolDraft.ffmpeg?.trim() || null,
        ffprobe: toolDraft.ffprobe?.trim() || null,
        ytDlp: toolDraft.ytDlp?.trim() || null,
        twitchDownloader: toolDraft.twitchDownloader?.trim() || null,
        agy: toolDraft.agy?.trim() || null,
        copilot: toolDraft.copilot?.trim() || null,
      };
      const updated = await api.patchSettings({ tools: normalized });
      setSettings(updated);
      setToolDraft(updated.tools);
      await onRefreshHealth();
      setBannerMsg("Rutas guardadas y verificadas.");
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSmokeTest = async () => {
    setSmokeRunning(true);
    setSmokeResult(null);
    try {
      const res = await api.executeAi({
        task: "subtitle_cleanup",
        language: "es",
        input: {
          lines: [
            { idx: 0, text: "que locura de clutch en valorant chavales" },
            { idx: 1, text: "clip it eso va directo a youtube shorts" },
          ],
        },
      });
      setSmokeResult(
        `¡IA funcionando! Respondió ${res.provider.toUpperCase()} (${res.model ?? "auto"}) en ${res.latencyMs} ms:\n` +
          JSON.stringify(res.data, null, 2),
      );
      await loadAll();
    } catch (err) {
      setSmokeResult(`Error al probar la IA:\n${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSmokeRunning(false);
    }
  };

  return (
    <div className="space-y-7 pb-8">
      {/* Cabecera amigable */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Centro de IA, Cuentas e Instalador</h1>
          <p className="mt-1 text-xs text-zinc-400">
            Inicia sesión con tus cuentas existentes (GitHub o Google) o descarga un modelo gratuito en tu propia tarjeta gráfica. Sin pagar APIs extra.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSmokeTest()}
            disabled={smokeRunning}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {smokeRunning ? "Probando IA..." : "Probar mi IA ahora"}
          </button>

          <button
            type="button"
            onClick={() => {
              void onRefreshHealth();
              void loadAll();
            }}
            disabled={healthLoading}
            className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3.5 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${healthLoading ? "animate-spin" : ""}`} />
            Verificar estado
          </button>
        </div>
      </div>

      {/* Barra de progreso global cuando se descarga un modelo Ollama o una herramienta */}
      {latestSetupJob && latestSetupJob.status === "running" && (
        <div className="glass-card rounded-xl border border-cyan-400/40 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-cyan-200">{latestSetupJob.message ?? "Instalando..."}</span>
            <span className="font-mono text-cyan-300">{Math.round(latestSetupJob.progress * 100)}%</span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              style={{ width: `${Math.max(5, Math.round(latestSetupJob.progress * 100))}%` }}
              className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-indigo-400 to-amber-400 transition-all duration-300"
            />
          </div>
        </div>
      )}

      {bannerError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
          {bannerError}
        </div>
      )}
      {bannerMsg && (
        <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/30 px-4 py-3 text-xs text-cyan-200">
          {bannerMsg}
        </div>
      )}
      {smokeResult && (
        <pre className="max-h-44 overflow-auto rounded-xl border border-emerald-500/30 bg-[#080B10] p-3.5 font-mono text-xs text-emerald-200">
          {smokeResult}
        </pre>
      )}

      {/* ═════════ TARJETA DE AUTO-ACTUALIZACIÓN EN 1 CLIC ═════════ */}
      {window.clipforge?.isElectron && (
        <section className="glass-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <span className="text-sm font-bold text-white">
                Actualizaciones Automáticas · Versión actual v{updater?.currentVersion ?? "0.5.0"}
              </span>
              {updater?.status === "up-to-date" && (
                <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                  ✓ Estás al día
                </span>
              )}
              {updater?.status === "downloaded" && (
                <span className="rounded-full border border-cyan-400/50 bg-cyan-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200">
                  v{updater.latestVersion} lista para instalar
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400">
              ClipForge comprueba automáticamente GitHub Releases cada 30 minutos y descarga las nuevas versiones en segundo plano.
              {updater?.checkedAt && (
                <span className="ml-1.5 text-zinc-500">
                  (Última comprobación: {formatRelativeDate(updater.checkedAt)})
                </span>
              )}
            </p>
            {updater?.status === "downloading" && (
              <div className="pt-1 space-y-1">
                <div className="h-2 w-72 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    style={{ width: `${Math.max(4, updater.progressPct)}%` }}
                    className="h-full rounded-full bg-cyan-400 transition-all"
                  />
                </div>
                <div className="font-mono text-[11px] text-cyan-300">
                  Descargando v{updater.latestVersion}: {updater.downloadedMb} / {updater.totalMb} MB ({updater.progressPct}%)
                </div>
              </div>
            )}
            {updater?.error && <div className="text-xs text-rose-300">Aviso actualizador: {updater.error}</div>}
          </div>

          <div className="flex items-center gap-2">
            {updater?.status === "downloaded" ? (
              <button
                type="button"
                onClick={() => void window.clipforge?.quitAndInstallUpdate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-400 px-4 py-2 text-xs font-extrabold text-slate-950 shadow hover:bg-emerald-300"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reiniciar y actualizar a v{updater.latestVersion}
              </button>
            ) : (
              <button
                type="button"
                disabled={updater?.status === "checking" || updater?.status === "downloading"}
                onClick={() => void window.clipforge?.checkForUpdates()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${updater?.status === "checking" ? "animate-spin" : ""}`} />
                {updater?.status === "checking" ? "Buscando..." : "Buscar actualizaciones"}
              </button>
            )}
          </div>
        </section>
      )}

      {/* ═════════ BLOQUE 1: CONECTAR CUENTAS DE IA (GITHUB & GOOGLE) ═════════ */}
      <section className="space-y-3">
        <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-300">
          1. Inicia sesión con tus suscripciones de IA (Opcional)
        </h2>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Tarjeta GitHub Copilot */}
          <div className="glass-card rounded-2xl p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-base font-bold text-white">GitHub Copilot</div>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    copilotCheck?.status === "ok"
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-200"
                  }`}
                >
                  {copilotCheck?.status === "ok" ? "Sesión iniciada" : "Sin iniciar sesión"}
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                Usa tu suscripción de GitHub Copilot para detectar los mejores momentos del stream, crear capítulos y escribir títulos virales.
              </p>
              {copilotCheck?.detail && <div className="text-xs text-cyan-300">{copilotCheck.detail}</div>}

              {/* Selectores dinámicos de modelo en GitHub Copilot */}
              {settings && (
                <div className="mt-2.5 rounded-xl border border-white/[0.07] bg-[#090C11] p-3 space-y-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-zinc-300">
                      Selección de modelos {copilotCatalog?.live ? "(en vivo desde tu cuenta)" : "(presets Copilot)"}
                    </span>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-zinc-300">
                      <input
                        type="checkbox"
                        checked={settings.ai.copilot.enabled}
                        onChange={(e) =>
                          void api
                            .patchSettings({ ai: { copilot: { enabled: e.target.checked } } })
                            .then(setSettings)
                        }
                        className="accent-cyan-400"
                      />
                      Usar Copilot
                    </label>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="block text-[11px] text-zinc-400">Modelo de Texto / Momentos</label>
                      <select
                        value={settings.ai.copilot.model ?? ""}
                        onChange={(e) => {
                          const val = e.target.value || null;
                          void api
                            .patchSettings({ ai: { copilot: { model: val } } })
                            .then((s) => {
                              setSettings(s);
                              setBannerMsg(`Modelo Copilot (texto): ${val ?? "Automático"}`);
                            });
                        }}
                        className="w-full rounded-lg border border-zinc-800 bg-[#0D1119] px-2.5 py-1.5 text-xs text-zinc-100"
                      >
                        <option value="">Automático (por defecto de Copilot)</option>
                        {(copilotCatalog?.models ?? []).map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                            {m.multiplier !== null ? ` (${m.multiplier}x)` : ""}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] text-zinc-400">Modelo Multimodal (Visión)</label>
                      <select
                        value={settings.ai.copilot.visionModel ?? ""}
                        onChange={(e) => {
                          const val = e.target.value || null;
                          void api
                            .patchSettings({ ai: { copilot: { visionModel: val } } })
                            .then((s) => {
                              setSettings(s);
                              setBannerMsg(`Modelo Copilot (visión): ${val ?? "Automático"}`);
                            });
                        }}
                        className="w-full rounded-lg border border-zinc-800 bg-[#0D1119] px-2.5 py-1.5 text-xs text-zinc-100"
                      >
                        <option value="">Automático (primer modelo con visión)</option>
                        {(copilotCatalog?.models ?? [])
                          .filter((m) => m.supportsVision)
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                              {m.multiplier !== null ? ` (${m.multiplier}x)` : ""}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {copilotDeviceCode && (
                <div className="mt-3 rounded-xl border border-amber-400/50 bg-amber-500/10 p-3.5 space-y-2">
                  <div className="text-xs font-semibold text-amber-200">
                    Copia este código y pégalo en la ventana de GitHub que se acaba de abrir:
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-black/50 px-4 py-2.5">
                    <span className="font-mono text-xl font-extrabold tracking-widest text-white">
                      {copilotDeviceCode.userCode}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(copilotDeviceCode.userCode);
                          setBannerMsg(`Código ${copilotDeviceCode.userCode} copiado.`);
                        }}
                        className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                      >
                        <ClipboardCopy className="h-3.5 w-3.5" /> Copiar
                      </button>
                      <button
                        type="button"
                        onClick={() => void openExternalUrl(copilotDeviceCode.verificationUri)}
                        className="inline-flex items-center gap-1 rounded bg-amber-400 px-2.5 py-1 text-xs font-bold text-black"
                      >
                        Abrir GitHub <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
              {copilotCheck?.status === "missing" ? (
                <button
                  type="button"
                  onClick={() => void handleInstallTool("copilot")}
                  className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
                >
                  <Download className="h-3.5 w-3.5" /> Instalar GitHub Copilot CLI
                </button>
              ) : copilotCheck?.status === "ok" ? (
                <button
                  type="button"
                  onClick={() => void handleCopilotLogout()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
                >
                  <LogOut className="h-3.5 w-3.5" /> Cerrar sesión de GitHub
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={copilotBusy}
                    onClick={() => void handleCopilotLogin()}
                    className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-cyan-500 to-blue-600 px-4 py-2 text-xs font-bold text-white shadow hover:opacity-95 disabled:opacity-50"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    {copilotBusy ? "Generando código..." : "Iniciar sesión con GitHub"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopilotTerminal()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-700"
                  >
                    <Terminal className="h-3.5 w-3.5" /> Login por consola
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Tarjeta Google Antigravity */}
          <div className="glass-card rounded-2xl p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="text-base font-bold text-white">Google Antigravity (Gemini)</div>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    agyStatus?.authenticated
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-200"
                  }`}
                >
                  {agyStatus?.authenticated
                    ? "Conectado con Google"
                    : agyStatus?.installed
                      ? "Falta iniciar sesión"
                      : "No instalado"}
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                Especialista en visión artificial: mira los fotogramas del directo, entiende jugadas sin voz y elige la miniatura más atractiva.
              </p>

              {/* Barras visuales de cuota restante */}
              {agyStatus?.groups && agyStatus.groups.length > 0 && (
                <div className="space-y-2 pt-1">
                  {agyStatus.groups.map((grp) => (
                    <div key={grp.name} className="rounded-lg bg-black/35 px-3 py-2 space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-zinc-300">{grp.name}</span>
                        <span className="font-mono font-semibold text-cyan-300">{grp.lowestPct}% disponible</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                        <div
                          style={{ width: `${Math.max(2, grp.lowestPct)}%` }}
                          className={`h-full rounded-full ${
                            grp.lowestPct > 25 ? "bg-emerald-400" : "bg-amber-400"
                          }`}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Selector dinámico de modelos y esfuerzo en Google Antigravity */}
              {settings && (
                <div className="mt-2 rounded-xl border border-white/[0.07] bg-[#090C11] p-3 space-y-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-zinc-300">
                      Modelo y esfuerzo {agyStatus?.liveModels ? "(catálogo agy en vivo)" : "(presets Antigravity)"}
                    </span>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-zinc-300">
                      <input
                        type="checkbox"
                        checked={settings.ai.antigravity.enabled}
                        onChange={(e) =>
                          void api
                            .patchSettings({ ai: { antigravity: { enabled: e.target.checked } } })
                            .then(setSettings)
                        }
                        className="accent-cyan-400"
                      />
                      Usar Antigravity
                    </label>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="space-y-1 sm:col-span-2">
                      <label className="block text-[11px] text-zinc-400">Modelo Antigravity (--model)</label>
                      <select
                        value={settings.ai.antigravity.model ?? ""}
                        onChange={(e) => {
                          const val = e.target.value || null;
                          void api
                            .patchSettings({ ai: { antigravity: { model: val } } })
                            .then((s) => {
                              setSettings(s);
                              setBannerMsg(`Modelo Antigravity activo: ${val ?? "Automático del plan"}`);
                            });
                        }}
                        className="w-full rounded-lg border border-zinc-800 bg-[#0D1119] px-2.5 py-1.5 text-xs text-zinc-100"
                      >
                        <option value="">Automático (modelo predeterminado de tu plan)</option>
                        <optgroup label="Google Gemini (usa barra Gemini Models)">
                          {(agyStatus?.models ?? [])
                            .filter((m) => m.group === "gemini")
                            .map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                              </option>
                            ))}
                        </optgroup>
                        {(agyStatus?.models ?? []).some((m) => m.group === "third_party") && (
                          <optgroup label="Terceros · Claude / GPT (usa barra Claude & GPT)">
                            {(agyStatus?.models ?? [])
                              .filter((m) => m.group === "third_party")
                              .map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                          </optgroup>
                        )}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] text-zinc-400">Razonamiento (--effort)</label>
                      <select
                        value={settings.ai.antigravity.effort ?? "low"}
                        onChange={(e) => {
                          const effort = e.target.value as "low" | "medium" | "high" | "xhigh" | "max";
                          void api
                            .patchSettings({ ai: { antigravity: { effort } } })
                            .then((s) => {
                              setSettings(s);
                              setBannerMsg(`Esfuerzo de razonamiento Antigravity: ${effort}`);
                            });
                        }}
                        className="w-full rounded-lg border border-zinc-800 bg-[#0D1119] px-2.5 py-1.5 text-xs text-zinc-100"
                      >
                        <option value="low">Low (Rápido · ahorra cuota)</option>
                        <option value="medium">Medium (Equilibrado)</option>
                        <option value="high">High (Profundo)</option>
                        <option value="xhigh">XHigh (Extra profundo)</option>
                        <option value="max">Max (Máximo análisis)</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
              <button
                type="button"
                onClick={() => void handleAntigravityLogin()}
                className="inline-flex items-center gap-2 rounded-lg border border-indigo-400/40 bg-indigo-500/20 px-4 py-2 text-xs font-semibold text-indigo-100 hover:bg-indigo-500/30"
              >
                <LogIn className="h-3.5 w-3.5" />
                {!agyStatus?.installed
                  ? "Descargar Antigravity CLI"
                  : agyStatus.authenticated
                    ? "Cambiar cuenta de Google"
                    : "Iniciar sesión con Google"}
              </button>
            </div>
          </div>
        </div>

        {/* Matriz visual de enrutamiento por tarea */}
        {settings && settings.ai.mode !== "local_only" && (
          <div className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-white">
                  ¿Qué proveedor quieres usar primero en cada tarea? (con fallback automático si se agota la cuota)
                </h3>
                <p className="text-[11px] text-zinc-400">
                  Elige el motor principal para cada fase; si falla o no tiene sesión, ClipForge salta solo al siguiente.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {(
                [
                  { task: "moment_detection", label: "Detectar mejores momentos" },
                  { task: "chapter_structuring", label: "Capítulos YouTube largos" },
                  { task: "metadata_generation", label: "Títulos virales y hashtags" },
                  { task: "thumbnail_selection", label: "Elegir mejor miniatura (Visión)" },
                  { task: "visual_frame_analysis", label: "Detectar pantallas BRB (Visión)" },
                  { task: "subtitle_cleanup", label: "Limpiar subtítulos masivos" },
                ] as const
              ).map(({ task, label }) => {
                const chain = settings.ai.policy[task] ?? ["copilot", "antigravity", "ollama"];
                const primary = chain[0] ?? "copilot";
                return (
                  <div
                    key={task}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#090C11] px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-zinc-200">{label}</div>
                      <div className="truncate font-mono text-[10px] text-zinc-500">{chain.join(" → ")}</div>
                    </div>
                    <select
                      value={primary}
                      onChange={(e) => void handleTaskPrimaryProvider(task, e.target.value as AIProviderId)}
                      className="rounded-lg border border-zinc-800 bg-[#0D1119] px-2 py-1 text-xs font-semibold text-cyan-200"
                    >
                      <option value="copilot">GitHub Copilot</option>
                      <option value="antigravity">Antigravity</option>
                      <option value="ollama">Ollama Local</option>
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* ═════════ BLOQUE 2: INSTALADOR DE MODELOS LOCALES OLLAMA ═════════ */}
      <section className="glass-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-base font-bold text-white">2. IA 100% Local y Gratuita en tu PC (Ollama)</h2>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                  ollamaCatalog?.daemonRunning
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-200"
                }`}
              >
                {ollamaCatalog?.daemonRunning
                  ? `Encendido · ${ollamaCatalog.installedModels.length} modelos`
                  : ollamaCatalog?.binaryInstalled
                    ? "Instalado (Apagado)"
                    : "No instalado"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-400">
              Funciona sin internet y sin cuentas usando tu tarjeta gráfica. Descarga con un clic el modelo que prefieras:
            </p>
          </div>

          <div className="flex items-center gap-2">
            {!ollamaCatalog?.binaryInstalled ? (
              <button
                type="button"
                onClick={() => void handleInstallTool("ollama")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-black hover:bg-amber-300"
              >
                <Download className="h-3.5 w-3.5" /> Instalar Ollama en 1 clic
              </button>
            ) : !ollamaCatalog.daemonRunning ? (
              <button
                type="button"
                disabled={ollamaStarting}
                onClick={() => void handleStartOllama()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <Power className="h-3.5 w-3.5" />
                {ollamaStarting ? "Encendiendo..." : "Encender Motor Ollama"}
              </button>
            ) : null}
          </div>
        </div>

        {/* Catálogo recomendado en tarjetas claras */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {(ollamaCatalog?.recommended ?? []).map((rec) => {
            const isInstalled = (ollamaCatalog?.installedModels ?? []).some(
              (m) => m.name === rec.id || m.name.startsWith(`${rec.id}:`),
            );
            const isActive =
              ollamaCatalog?.activeTextModel === rec.id || ollamaCatalog?.activeVisionModel === rec.id;

            return (
              <div
                key={rec.id}
                className={`flex flex-col justify-between rounded-xl border p-3.5 space-y-3 ${
                  isActive
                    ? "border-cyan-400/50 bg-cyan-500/10"
                    : "border-white/[0.07] bg-black/30"
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                      {rec.badge}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400">{rec.sizeLabel}</span>
                  </div>
                  <div className="text-sm font-bold text-white">{rec.title}</div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">{rec.description}</p>
                </div>

                <div className="flex items-center justify-between gap-1.5 pt-1">
                  {isInstalled ? (
                    <>
                      <button
                        type="button"
                        disabled={isActive}
                        onClick={() => void handleUseInstalledModel(rec.id, rec.role)}
                        className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                          isActive
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-zinc-800 text-zinc-200 hover:bg-zinc-700"
                        }`}
                      >
                        {isActive ? "✓ Modelo activo" : "Usar este modelo"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteModel(rec.id)}
                        title="Borrar del disco"
                        className="rounded-lg p-1.5 text-zinc-500 hover:bg-rose-950/50 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={!ollamaCatalog?.binaryInstalled}
                      onClick={() => void handlePullModel(rec.id, rec.role)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
                    >
                      <Download className="h-3.5 w-3.5" /> Descargar ({rec.sizeLabel})
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Descarga de cualquier otro modelo por nombre */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
          <div className="flex flex-1 min-w-[260px] items-center gap-2">
            <input
              type="text"
              value={customModelInput}
              onChange={(e) => setCustomModelInput(e.target.value)}
              placeholder="¿Quieres otro modelo de ollama.com? Escribe su nombre (ej. llama3.2:3b)..."
              className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-1.5 font-mono text-xs text-zinc-200"
            />
            <button
              type="button"
              disabled={!customModelInput.trim() || !ollamaCatalog?.binaryInstalled}
              onClick={() => void handlePullModel(customModelInput.trim(), "text")}
              className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
            >
              Descargar modelo
            </button>
          </div>

          {settings && (
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-zinc-400">Modo de trabajo:</span>
              {(
                [
                  { id: "hybrid", label: "Híbrido Automático" },
                  { id: "local_only", label: "Solo Local (Ollama)" },
                  { id: "cloud_preferred", label: "Cuentas Primero" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void handleModeChange(m.id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                    settings.ai.mode === m.id
                      ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40"
                      : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ═════════ BLOQUE 3: ESTADO DE COMPONENTES MULTIMEDIA + AUTO-INSTALADOR ═════════ */}
      <section className="space-y-3">
        <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-300">
          3. Componentes de Vídeo, Audio y Aceleración Gráfica
        </h2>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {(health?.checks ?? []).map((chk: HealthCheckResult) => {
            const badge = STATUS_BADGE[chk.status];
            const installKey = INSTALLABLE_MAP[chk.id];
            return (
              <div key={chk.id} className="glass-card rounded-xl p-4 flex flex-col justify-between space-y-3">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <StatusIcon status={chk.status} />
                      <span className="text-xs font-bold text-white">{chk.label}</span>
                    </div>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>
                  {chk.version && <div className="mt-1.5 font-mono text-[11px] text-cyan-300/90">{chk.version}</div>}
                  {chk.detail && <p className="mt-1 text-xs text-zinc-400 break-words">{chk.detail}</p>}
                </div>

                {chk.status === "missing" && installKey && (
                  <button
                    type="button"
                    onClick={() => void handleInstallTool(installKey)}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                  >
                    <Download className="h-3.5 w-3.5" /> Instalar automáticamente en 1 clic
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* ═════════ BLOQUE 4: CALIDAD DE VOZ Y PRE-FILTRO HYPE ═════════ */}
      {settings && (
        <section className="glass-card rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-bold text-white">Calidad de Subtítulos Automáticos y Detector de Hype</h2>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <label className="block text-xs text-zinc-400">Precisión de voz (Whisper)</label>
              <select
                value={settings.mediaWorker.whisperModel}
                onChange={(e) =>
                  void api
                    .patchSettings({
                      mediaWorker: {
                        whisperModel: e.target.value as PublicSettings["mediaWorker"]["whisperModel"],
                      },
                    })
                    .then(setSettings)
                }
                className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
              >
                <option value="tiny">Muy rápido (tiny)</option>
                <option value="base">Ligero (base)</option>
                <option value="small">Equilibrado · Recomendado (small)</option>
                <option value="medium">Alta precisión (medium)</option>
                <option value="large-v3-turbo">Estudio Máximo GPU (large-v3-turbo)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-xs text-zinc-400">Idioma de tus directos</label>
              <select
                value={settings.mediaWorker.whisperLanguage}
                onChange={(e) =>
                  void api.patchSettings({ mediaWorker: { whisperLanguage: e.target.value } }).then(setSettings)
                }
                className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
              >
                <option value="es">Español</option>
                <option value="en">Inglés</option>
                <option value="auto">Detectar automáticamente</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-xs text-zinc-400">
                Exigencia del detector ({settings.mediaWorker.minHypeScore}/100)
              </label>
              <input
                type="range"
                min={15}
                max={85}
                value={settings.mediaWorker.minHypeScore}
                onChange={(e) =>
                  void api
                    .patchSettings({ mediaWorker: { minHypeScore: Number(e.target.value) } })
                    .then(setSettings)
                }
                className="mt-2.5 w-full accent-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs text-zinc-400">Máximo de clips sugeridos por directo</label>
              <input
                type="number"
                min={1}
                max={25}
                value={settings.mediaWorker.maxCandidateWindows}
                onChange={(e) =>
                  void api
                    .patchSettings({
                      mediaWorker: {
                        maxCandidateWindows: Math.min(25, Math.max(1, Number(e.target.value) || 10)),
                      },
                    })
                    .then(setSettings)
                }
                className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 font-mono text-xs text-zinc-200"
              />
            </div>
          </div>
        </section>
      )}

      {/* ═════════ BLOQUE 5: OPCIONES AVANZADAS PLEGABLES ═════════ */}
      <details className="glass-card rounded-2xl p-4">
        <summary className="cursor-pointer text-xs font-semibold text-zinc-400 hover:text-zinc-200">
          Opciones avanzadas para usuarios expertos (rutas manuales de ejecutables y registro técnico de IA)
        </summary>

        <div className="mt-4 space-y-5 border-t border-white/[0.06] pt-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                <Wrench className="h-3.5 w-3.5 text-zinc-400" /> Rutas personalizadas
              </span>
              <button
                type="button"
                onClick={() => void handleSaveTools()}
                disabled={savingSettings}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-100 hover:bg-zinc-700"
              >
                <Save className="h-3.5 w-3.5" />
                {savingSettings ? "Guardando..." : "Guardar rutas"}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {TOOL_FIELD_LABELS.map((f) => (
                <div key={f.key} className="space-y-1">
                  <label className="block text-[11px] text-zinc-400">{f.label}</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={toolDraft[f.key] ?? ""}
                      onChange={(e) => setToolDraft((prev) => ({ ...prev, [f.key]: e.target.value }))}
                      placeholder={f.placeholder}
                      className="w-full rounded border border-zinc-800 bg-[#090C11] px-2.5 py-1.5 font-mono text-xs text-zinc-200"
                    />
                    {window.clipforge?.isElectron && (
                      <button
                        type="button"
                        onClick={async () => {
                          const picked = await window.clipforge?.pickBinary();
                          if (picked) setToolDraft((prev) => ({ ...prev, [f.key]: picked }));
                        }}
                        className="rounded border border-zinc-800 bg-[#0D1015] px-2 text-zinc-400 hover:text-zinc-200"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {usageSummary.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-300">
                <Activity className="h-3.5 w-3.5 text-amber-400" /> Estadísticas de llamadas IA (últimas 24h)
              </div>
              <div className="grid grid-cols-3 gap-2">
                {usageSummary.map((s) => (
                  <div key={s.provider} className="rounded-lg border border-zinc-800 bg-black/30 p-2.5 text-xs">
                    <span className="font-mono uppercase text-zinc-400">{s.provider}</span>:{" "}
                    <strong className="text-white">
                      {s.successes}/{s.calls}
                    </strong>{" "}
                    OK (~{s.avgLatencyMs}ms)
                  </div>
                ))}
              </div>
              {usageRecent.length > 0 && (
                <div className="text-[11px] font-mono text-zinc-500">
                  Última llamada: {usageRecent[0]?.provider} · {usageRecent[0]?.task} ({usageRecent[0]?.latencyMs}ms)
                </div>
              )}
            </div>
          )}

          {health && (
            <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-500">
              <Cpu className="h-3.5 w-3.5" /> Carpeta local de datos: {health.dataDir}
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
