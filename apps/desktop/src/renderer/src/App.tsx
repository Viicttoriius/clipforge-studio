import { useCallback, useEffect, useState } from "react";
import type { HealthReport, Job, ServerEvent } from "@clipforge/shared";
import {
  AlertCircle,
  ArrowDownCircle,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  Cpu,
  Film,
  Layers,
  Radio,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type { UpdaterState } from "../../preload/bridge.js";
import { api } from "./lib/api.js";
import { useLiveEvents } from "./lib/useLiveEvents.js";
import { ReviewStudioView } from "./views/ReviewStudioView.js";
import { SchedulerView } from "./views/SchedulerView.js";
import { SystemHealthView } from "./views/SystemHealthView.js";
import { TemplatesView } from "./views/TemplatesView.js";
import { VodHubView } from "./views/VodHubView.js";

type NavSection = "vod_hub" | "review_studio" | "templates" | "scheduler" | "system_health";

const NAV_ITEMS: {
  id: NavSection;
  step: string;
  label: string;
  subtitle: string;
  icon: typeof Film;
}[] = [
  { id: "vod_hub", step: "1", label: "Mis Directos", subtitle: "Twitch, Kick y grabaciones OBS", icon: Film },
  { id: "review_studio", step: "2", label: "Estudio de Clips", subtitle: "Shorts 9:16 y Vídeo Largo", icon: Clapperboard },
  { id: "templates", step: "3", label: "Diseño 9:16", subtitle: "Plantillas por juego y subtítulos", icon: Layers },
  { id: "scheduler", step: "4", label: "Publicar", subtitle: "Calendario YouTube, TikTok y Reels", icon: CalendarClock },
  { id: "system_health", step: "⚙", label: "IA y Ajustes", subtitle: "Cuentas, modelos e instalador", icon: Sparkles },
];

export function App() {
  const [section, setSection] = useState<NavSection>("vod_hub");
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [vodRefreshToken, setVodRefreshToken] = useState(0);
  const [selectedStudioVodId, setSelectedStudioVodId] = useState<string | null>(null);
  const [activeJobsByVod, setActiveJobsByVod] = useState<Record<string, Job>>({});
  const [latestSetupJob, setLatestSetupJob] = useState<Job | null>(null);
  const [updater, setUpdater] = useState<UpdaterState | null>(null);

  useEffect(() => {
    if (!window.clipforge?.getUpdaterState) return;
    void window.clipforge.getUpdaterState().then((st) => {
      if (st) setUpdater(st);
    });
    return window.clipforge.onUpdaterState((st) => {
      setUpdater(st);
    });
  }, []);

  const refreshHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const report = await api.getHealth(false);
      setHealth(report);
    } catch {
      // el indicador WS muestra reconexión si el servidor aún arranca
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  const handleServerEvent = useCallback((ev: ServerEvent) => {
    if (ev.type === "health.updated") {
      setHealth(ev.report);
    } else if (ev.type === "job.updated") {
      if (ev.job.vodId) {
        setActiveJobsByVod((prev) => ({ ...prev, [ev.job.vodId!]: ev.job }));
      }
      if (ev.job.type === "ollama_pull" || ev.job.type === "install_tool") {
        setLatestSetupJob(ev.job);
      }
      setVodRefreshToken((n) => n + 1);
    } else if (ev.type === "vod.upserted" || ev.type === "vod.deleted" || ev.type === "log") {
      setVodRefreshToken((n) => n + 1);
    }
  }, []);

  const { wsState, lastEventText } = useLiveEvents(handleServerEvent);

  const aiReadyCount =
    health?.checks.filter((c) => ["copilot", "agy", "ollama"].includes(c.id) && c.status === "ok").length ?? 0;
  const nvencReady = health?.checks.find((c) => c.id === "nvenc")?.status === "ok";
  const ffmpegReady = health?.checks.find((c) => c.id === "ffmpeg")?.status === "ok";

  return (
    <div className="flex h-screen w-screen flex-col text-zinc-100">
      {/* Banner automático de Auto-Actualización (autodescarga en segundo plano + 1 clic para reiniciar) */}
      {updater?.status === "downloading" && (
        <div className="flex items-center justify-between border-b border-cyan-500/30 bg-[#0D1824] px-5 py-2 text-xs text-cyan-200">
          <div className="flex items-center gap-2">
            <ArrowDownCircle className="h-4 w-4 animate-bounce text-cyan-400" />
            <span>
              Nueva versión <strong>v{updater.latestVersion}</strong> detectada · Descargando actualización en segundo plano ({updater.downloadedMb} / {updater.totalMb} MB)...
            </span>
          </div>
          <span className="font-mono font-bold text-cyan-300">{updater.progressPct}%</span>
        </div>
      )}

      {(updater?.status === "downloaded" || updater?.status === "installing") && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-500/40 bg-[#0D211B] px-5 py-2.5 text-xs text-emerald-100">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            <span>
              ¡Actualización <strong>ClipForge Studio v{updater.latestVersion}</strong> descargada y lista para instalar!
            </span>
          </div>
          <button
            type="button"
            disabled={updater.status === "installing"}
            onClick={() => void window.clipforge?.quitAndInstallUpdate()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-400 px-3.5 py-1.5 text-xs font-extrabold text-slate-950 shadow hover:bg-emerald-300 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${updater.status === "installing" ? "animate-spin" : ""}`} />
            {updater.status === "installing" ? "Reiniciando y actualizando..." : "Reiniciar y actualizar ahora"}
          </button>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar Moderno */}
        <aside className="flex w-68 shrink-0 flex-col justify-between border-r border-[#1E2634] bg-[#0B0E14] px-3.5 py-5">
          <div className="space-y-6">
            {/* Marca con Logo Oficial */}
            <div className="flex items-center gap-3 px-2">
              <img
                src="./logo.png"
                alt="ClipForge Studio"
                className="h-11 w-11 rounded-xl shadow-lg shadow-cyan-500/15 ring-1 ring-white/10"
              />
              <div>
                <div className="text-base font-bold tracking-tight text-white">ClipForge Studio</div>
                <div className="text-[11px] font-medium text-cyan-400/90">Creador Automático de Clips</div>
              </div>
            </div>

            {/* Menú Guiado */}
            <nav className="space-y-1.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={`group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-all ${
                      active
                        ? "bg-gradient-to-r from-cyan-500/20 via-indigo-500/10 to-transparent text-white ring-1 ring-cyan-400/35 shadow-sm"
                        : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100"
                    }`}
                  >
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
                        active
                          ? "bg-cyan-500/20 text-cyan-300"
                          : "bg-white/[0.04] text-zinc-400 group-hover:text-zinc-200"
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold">{item.label}</span>
                        {item.id === "system_health" && (
                          <span
                            className={`h-2 w-2 rounded-full ${
                              aiReadyCount > 0 && ffmpegReady ? "bg-emerald-400" : "bg-amber-400 animate-pulse"
                            }`}
                          />
                        )}
                      </div>
                      <div className="truncate text-[10px] text-zinc-500">{item.subtitle}</div>
                    </div>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Tarjeta de estado amigable abajo */}
          <div className="glass-card rounded-xl p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">Inteligencia Artificial</span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  aiReadyCount > 0
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-amber-500/15 text-amber-300"
                }`}
              >
                {aiReadyCount > 0 ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" /> {aiReadyCount} activa{aiReadyCount > 1 ? "s" : ""}
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3 w-3" /> Configurar
                  </>
                )}
              </span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">Tarjeta Gráfica</span>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-300">
                <Cpu className="h-3 w-3" />
                {nvencReady ? "NVIDIA Turbo" : "Modo Automático"}
              </span>
            </div>

            {aiReadyCount === 0 && section !== "system_health" && (
              <button
                type="button"
                onClick={() => setSection("system_health")}
                className="mt-1 w-full rounded-lg bg-gradient-to-r from-cyan-500 to-indigo-500 py-1.5 text-[11px] font-semibold text-white shadow hover:opacity-95"
              >
                Conectar IA Gratis →
              </button>
            )}
          </div>
        </aside>

        {/* Área Principal */}
        <main className="flex-1 overflow-y-auto px-7 py-6">
          {section === "vod_hub" && (
            <VodHubView
              refreshToken={vodRefreshToken}
              activeJobsByVod={activeJobsByVod}
              onOpenInStudio={(vodId) => {
                setSelectedStudioVodId(vodId);
                setSection("review_studio");
              }}
              onOpenSetup={() => setSection("system_health")}
              aiReady={aiReadyCount > 0}
            />
          )}
          {section === "review_studio" && (
            <ReviewStudioView
              selectedVodId={selectedStudioVodId}
              onSelectVodId={setSelectedStudioVodId}
            />
          )}
          {section === "templates" && <TemplatesView />}
          {section === "scheduler" && <SchedulerView refreshToken={vodRefreshToken} />}
          {section === "system_health" && (
            <SystemHealthView
              health={health}
              onRefreshHealth={refreshHealth}
              healthLoading={healthLoading}
              latestSetupJob={latestSetupJob}
              updater={updater}
            />
          )}
        </main>
      </div>

      {/* Barra de Actividad Inferior */}
      <footer className="flex h-8 shrink-0 items-center justify-between border-t border-white/[0.06] bg-[#080A0E] px-5 text-[11px] text-zinc-400">
        <div className="flex items-center gap-2 min-w-0">
          <Radio
            className={`h-3.5 w-3.5 shrink-0 ${
              wsState === "live" ? "text-emerald-400" : wsState === "connecting" ? "text-amber-400" : "text-rose-400"
            }`}
          />
          <span className="font-medium text-zinc-300">
            {wsState === "live" ? "Estudio conectado" : "Conectando motor local..."}
          </span>
          {lastEventText && (
            <>
              <span className="text-zinc-700">·</span>
              <span className="truncate text-zinc-400">{lastEventText}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3 text-zinc-400 shrink-0">
          <span>ClipForge Studio v{updater?.currentVersion ?? "0.5.0"}</span>
          <span>·</span>
          <span>100% Privado en tu PC</span>
        </div>
      </footer>
    </div>
  );
}
