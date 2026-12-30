import { useCallback, useEffect, useState } from "react";
import type { Job, LiveChatSession, PlatformSource, Vod, VodPipelineStatus } from "@clipforge/shared";
import {
  Clapperboard,
  ExternalLink,
  Film,
  FolderSearch,
  HardDrive,
  Link2,
  MessageSquareMore,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Tv,
} from "lucide-react";
import { api, openExternalUrl } from "../lib/api.js";
import { formatDuration, formatRelativeDate } from "../lib/format.js";

interface Props {
  refreshToken: number;
  activeJobsByVod: Readonly<Record<string, Job>>;
  onOpenInStudio: (vodId: string) => void;
  onOpenSetup: () => void;
  aiReady: boolean;
}

const PLATFORM_STYLE: Record<PlatformSource, { label: string; cls: string }> = {
  twitch: { label: "TWITCH", cls: "bg-purple-500/25 text-purple-200 border-purple-400/40" },
  kick: { label: "KICK", cls: "bg-lime-500/25 text-lime-200 border-lime-400/40" },
  local: { label: "GRABACIÓN PC", cls: "bg-cyan-500/25 text-cyan-200 border-cyan-400/40" },
};

const STATUS_LABELS: Record<VodPipelineStatus, { label: string; cls: string }> = {
  discovered: { label: "Nuevo · Sin analizar", cls: "text-zinc-300 bg-white/10" },
  queued: { label: "Preparando análisis...", cls: "text-amber-200 bg-amber-500/20" },
  ingesting_audio: { label: "1/4 Extrayendo audio ligero", cls: "text-cyan-200 bg-cyan-500/20" },
  transcribing: { label: "2/4 Transcribiendo voz", cls: "text-cyan-200 bg-cyan-500/20" },
  analyzing: { label: "3/4 Detectando picos Hype", cls: "text-indigo-200 bg-indigo-500/20" },
  ai_review: { label: "4/4 IA eligiendo mejores clips", cls: "text-fuchsia-200 bg-fuchsia-500/20" },
  awaiting_review: { label: "✓ Clips listos para revisar", cls: "text-emerald-200 bg-emerald-500/20" },
  rendering: { label: "Creando vídeo...", cls: "text-amber-200 bg-amber-500/20" },
  ready: { label: "✓ Vídeo terminado", cls: "text-emerald-200 bg-emerald-500/25" },
  published: { label: "✓ Publicado", cls: "text-emerald-100 bg-emerald-500/35" },
  failed: { label: "Necesita atención", cls: "text-rose-200 bg-rose-500/25" },
  archived: { label: "Archivado", cls: "text-zinc-500 bg-zinc-900" },
};

const BUSY_STATUSES = new Set<VodPipelineStatus>([
  "queued",
  "ingesting_audio",
  "transcribing",
  "analyzing",
  "ai_review",
]);

export function VodHubView({ refreshToken, activeJobsByVod, onOpenInStudio, onOpenSetup, aiReady }: Props) {
  const [vods, setVods] = useState<Vod[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [platformFilter, setPlatformFilter] = useState<PlatformSource | "">("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [activePanel, setActivePanel] = useState<"none" | "local" | "url" | "twitch" | "kick" | "chat_rec">("none");

  const [localPath, setLocalPath] = useState("");
  const [localChannel, setLocalChannel] = useState("Mi Canal");
  const [localGame, setLocalGame] = useState("");
  const [localFolder, setLocalFolder] = useState("");

  const [importUrl, setImportUrl] = useState("");
  const [importGame, setImportGame] = useState("");

  const [twitchClientId, setTwitchClientId] = useState("");
  const [twitchSecret, setTwitchSecret] = useState("");
  const [twitchChannel, setTwitchChannel] = useState("");
  const [hasStoredSecret, setHasStoredSecret] = useState(false);

  const [kickChannel, setKickChannel] = useState("");
  const [kickSyncing, setKickSyncing] = useState(false);

  const [chatPlatform, setChatPlatform] = useState<"kick" | "twitch">("kick");
  const [chatChannel, setChatChannel] = useState("");
  const [liveSessions, setLiveSessions] = useState<LiveChatSession[]>([]);

  const loadVods = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listVods({
        platform: platformFilter || undefined,
        search: search || undefined,
      });
      setVods(res.items);
      setTotal(res.total);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [platformFilter, search]);

  const loadChatSessions = useCallback(async () => {
    try {
      const res = await api.listLiveChat();
      setLiveSessions(res.sessions);
    } catch {
      // worker arrancando
    }
  }, []);

  useEffect(() => {
    void loadVods();
  }, [loadVods, refreshToken]);

  useEffect(() => {
    void loadChatSessions();
    void api
      .getSettings()
      .then((s) => {
        setTwitchClientId(s.twitch.clientId ?? "");
        setTwitchChannel(s.twitch.channelLogin ?? "");
        setHasStoredSecret(s.twitch.hasClientSecret);
        setKickChannel(s.kick.channelSlug ?? "");
        setLocalFolder(s.storage.obsRecordingsDir ?? s.kick.obsFolder ?? "");
      })
      .catch(() => undefined);
  }, [loadChatSessions]);

  const handleRegisterLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!localPath.trim()) return;
    setError(null);
    try {
      await api.registerLocalFile({
        path: localPath.trim(),
        channel: localChannel.trim() || "local",
        game: localGame.trim() || undefined,
      });
      setLocalPath("");
      setActivePanel("none");
      await loadVods();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleScanFolder = async () => {
    if (!localFolder.trim()) return;
    setError(null);
    try {
      await api.patchSettings({ storage: { obsRecordingsDir: localFolder.trim() } });
      await api.scanLocalFolder(localFolder.trim(), localChannel.trim() || "OBS");
      setActivePanel("none");
      await loadVods();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importUrl.trim()) return;
    setError(null);
    try {
      await api.importVodUrl(importUrl.trim(), importGame);
      setImportUrl("");
      setImportGame("");
      setActivePanel("none");
      await loadVods();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSyncTwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.patchSettings({
        twitch: {
          clientId: twitchClientId.trim() || null,
          ...(twitchSecret.trim() ? { clientSecret: twitchSecret.trim() } : {}),
          channelLogin: twitchChannel.trim() || null,
        },
      });
      if (twitchSecret.trim()) {
        setHasStoredSecret(true);
        setTwitchSecret("");
      }
      await api.syncTwitch(twitchChannel.trim() || undefined);
      setActivePanel("none");
      await loadVods();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSyncKick = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kickChannel.trim()) return;
    setKickSyncing(true);
    setError(null);
    try {
      await api.syncKick(kickChannel.trim());
      setActivePanel("none");
      await loadVods();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setKickSyncing(false);
    }
  };

  const handleStartLiveChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatChannel.trim()) return;
    setError(null);
    try {
      await api.startLiveChat(chatPlatform, chatChannel.trim(), localFolder.trim() || undefined);
      setChatChannel("");
      await loadChatSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-6 pb-8">
      {/* Hero Banner Visual con Guía Fácil en 3 Pasos */}
      <div className="relative overflow-hidden rounded-2xl border border-white/10 shadow-xl">
        <img
          src="./hero-banner.png"
          alt="ClipForge Studio"
          className="absolute inset-0 h-full w-full object-cover opacity-35"
        />
        <div className="relative bg-gradient-to-r from-[#0B0F17]/95 via-[#0B0F17]/80 to-[#0B0F17]/65 p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="max-w-xl space-y-1.5">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-3 py-0.5 text-[11px] font-semibold text-cyan-300 ring-1 ring-cyan-400/30">
                <Sparkles className="h-3 w-3" /> Convierte directos largos en Shorts virales y vídeos editados
              </div>
              <h1 className="text-2xl font-extrabold tracking-tight text-white">
                Tus Directos y Grabaciones
              </h1>
              <p className="text-xs text-zinc-300 leading-relaxed">
                No necesitas saber editar ni descargar archivos gigantes: ClipForge escucha el directo, detecta las risas, gritos y explosiones del chat, y te prepara los mejores clips con subtítulos dinámicos.
              </p>
            </div>

            {!aiReady && (
              <button
                type="button"
                onClick={onOpenSetup}
                className="rounded-xl bg-gradient-to-r from-amber-400 to-orange-400 px-4 py-2.5 text-xs font-extrabold text-slate-950 shadow-lg hover:opacity-95"
              >
                ⚡ Conectar mi IA primero (1 clic)
              </button>
            )}
          </div>

          {/* 3 Pasos visuales */}
          <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {[
              { n: "1", title: "Trae tu directo", desc: "Elige un vídeo OBS de tu PC o pega un enlace de Twitch/Kick" },
              { n: "2", title: "Pulsa «Buscar Momentos»", desc: "La IA detecta las mejores jugadas sin bajar el vídeo entero" },
              { n: "3", title: "Revisa y publica", desc: "Crea Shorts 9:16 con subtítulos o el vídeo largo sin silencios" },
            ].map((step) => (
              <div
                key={step.n}
                className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-black/35 px-3.5 py-2.5 backdrop-blur-sm"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/25 font-mono text-[11px] font-bold text-cyan-200">
                  {step.n}
                </span>
                <div>
                  <div className="text-xs font-bold text-white">{step.title}</div>
                  <div className="text-[11px] text-zinc-400">{step.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Botones grandes e intuitivos para añadir vídeos */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        <button
          type="button"
          onClick={() => setActivePanel(activePanel === "local" ? "none" : "local")}
          className={`flex items-center gap-2.5 rounded-xl border p-3 text-left transition ${
            activePanel === "local"
              ? "border-cyan-400 bg-cyan-500/15 text-white"
              : "glass-card glass-card-hover text-zinc-200"
          }`}
        >
          <HardDrive className="h-5 w-5 text-cyan-400 shrink-0" />
          <div>
            <div className="text-xs font-bold">Vídeo de mi PC</div>
            <div className="text-[10px] text-zinc-400">Grabaciones OBS</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActivePanel(activePanel === "url" ? "none" : "url")}
          className={`flex items-center gap-2.5 rounded-xl border p-3 text-left transition ${
            activePanel === "url"
              ? "border-emerald-400 bg-emerald-500/15 text-white"
              : "glass-card glass-card-hover text-zinc-200"
          }`}
        >
          <Link2 className="h-5 w-5 text-emerald-400 shrink-0" />
          <div>
            <div className="text-xs font-bold">Pegar Enlace</div>
            <div className="text-[10px] text-zinc-400">URL Twitch o Kick</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActivePanel(activePanel === "twitch" ? "none" : "twitch")}
          className={`flex items-center gap-2.5 rounded-xl border p-3 text-left transition ${
            activePanel === "twitch"
              ? "border-purple-400 bg-purple-500/15 text-white"
              : "glass-card glass-card-hover text-zinc-200"
          }`}
        >
          <Radio className="h-5 w-5 text-purple-400 shrink-0" />
          <div>
            <div className="text-xs font-bold">Canal Twitch</div>
            <div className="text-[10px] text-zinc-400">Importar directos</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActivePanel(activePanel === "kick" ? "none" : "kick")}
          className={`flex items-center gap-2.5 rounded-xl border p-3 text-left transition ${
            activePanel === "kick"
              ? "border-lime-400 bg-lime-500/15 text-white"
              : "glass-card glass-card-hover text-zinc-200"
          }`}
        >
          <Tv className="h-5 w-5 text-lime-400 shrink-0" />
          <div>
            <div className="text-xs font-bold">Canal Kick</div>
            <div className="text-[10px] text-zinc-400">Directos + OBS</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActivePanel(activePanel === "chat_rec" ? "none" : "chat_rec");
            void loadChatSessions();
          }}
          className={`flex items-center gap-2.5 rounded-xl border p-3 text-left transition ${
            activePanel === "chat_rec"
              ? "border-amber-400 bg-amber-500/15 text-white"
              : "glass-card glass-card-hover text-zinc-200"
          }`}
        >
          <MessageSquareMore className="h-5 w-5 text-amber-400 shrink-0" />
          <div>
            <div className="text-xs font-bold">Grabar Chat ({liveSessions.length})</div>
            <div className="text-[10px] text-zinc-400">En directo para OBS</div>
          </div>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Paneles desplegables */}
      {activePanel === "local" && (
        <div className="glass-card grid grid-cols-1 gap-5 rounded-2xl p-5 lg:grid-cols-2">
          <form onSubmit={(e) => void handleRegisterLocal(e)} className="space-y-3">
            <div className="text-sm font-bold text-cyan-300">Elegir un archivo de vídeo de mi ordenador</div>
            <div className="flex gap-2">
              <input
                type="text"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="Selecciona tu grabación .mp4 o .mkv..."
                className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
              />
              {window.clipforge?.isElectron && (
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await window.clipforge?.pickVideoFile();
                    if (picked) setLocalPath(picked);
                  }}
                  className="shrink-0 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
                >
                  Buscar vídeo...
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={localChannel}
                onChange={(e) => setLocalChannel(e.target.value)}
                placeholder="Tu nombre / Canal"
                className="rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
              />
              <input
                type="text"
                value={localGame}
                onChange={(e) => setLocalGame(e.target.value)}
                placeholder="Juego (ej. Valorant, Fortnite)"
                className="rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/40 px-4 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30"
            >
              <Plus className="h-3.5 w-3.5" /> Añadir a Mis Directos
            </button>
          </form>

          <div className="space-y-3 border-t border-white/10 pt-4 lg:border-t-0 lg:border-l lg:pl-5 lg:pt-0">
            <div className="text-sm font-bold text-cyan-300">O importar toda tu carpeta de grabaciones de OBS</div>
            <div className="flex gap-2">
              <input
                type="text"
                value={localFolder}
                onChange={(e) => setLocalFolder(e.target.value)}
                placeholder="Carpeta donde OBS guarda tus vídeos"
                className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
              />
              {window.clipforge?.isElectron && (
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await window.clipforge?.pickDirectory();
                    if (picked) setLocalFolder(picked);
                  }}
                  className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-700"
                >
                  Elegir carpeta...
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleScanFolder()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-semibold text-zinc-100 hover:bg-zinc-700"
            >
              <FolderSearch className="h-3.5 w-3.5" /> Importar todos los vídeos de esa carpeta
            </button>
          </div>
        </div>
      )}

      {activePanel === "url" && (
        <form onSubmit={(e) => void handleImportUrl(e)} className="glass-card flex flex-wrap items-end gap-3 rounded-2xl p-5">
          <div className="flex-1 min-w-[260px] space-y-1">
            <label className="block text-xs font-semibold text-emerald-300">
              Pega el enlace del directo (Twitch o Kick)
            </label>
            <input
              type="url"
              required
              value={importUrl}
              onChange={(e) => setImportUrl(e.target.value)}
              placeholder="https://www.twitch.tv/videos/... o https://kick.com/canal/videos/..."
              className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
            />
          </div>
          <div className="w-56 space-y-1">
            <label className="block text-xs text-zinc-400">Juego (opcional)</label>
            <input
              type="text"
              value={importGame}
              onChange={(e) => setImportGame(e.target.value)}
              placeholder="Ej. Minecraft"
              className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
            />
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
          >
            <Plus className="h-3.5 w-3.5" /> Añadir directo
          </button>
        </form>
      )}

      {activePanel === "twitch" && (
        <form
          onSubmit={(e) => void handleSyncTwitch(e)}
          className="glass-card grid grid-cols-1 gap-3 rounded-2xl p-5 md:grid-cols-4"
        >
          <div className="space-y-1">
            <label className="block text-xs text-purple-300">Twitch Client ID</label>
            <input
              type="text"
              value={twitchClientId}
              onChange={(e) => setTwitchClientId(e.target.value)}
              placeholder="Client ID (dev.twitch.tv)"
              className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 font-mono text-xs text-zinc-200"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs text-purple-300">
              Client Secret {hasStoredSecret && <span className="text-emerald-400">(guardado)</span>}
            </label>
            <input
              type="password"
              value={twitchSecret}
              onChange={(e) => setTwitchSecret(e.target.value)}
              placeholder={hasStoredSecret ? "••••••••" : "Client Secret"}
              className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 font-mono text-xs text-zinc-200"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs text-purple-300">Nombre del canal de Twitch</label>
            <input
              type="text"
              required
              value={twitchChannel}
              onChange={(e) => setTwitchChannel(e.target.value)}
              placeholder="ej. ibai"
              className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-purple-500 px-4 py-2 text-xs font-bold text-white hover:bg-purple-400"
            >
              <Settings2 className="h-3.5 w-3.5" /> Traer últimos directos
            </button>
          </div>
        </form>
      )}

      {activePanel === "kick" && (
        <form onSubmit={(e) => void handleSyncKick(e)} className="glass-card flex flex-wrap items-end gap-3 rounded-2xl p-5">
          <div className="flex-1 min-w-[240px] space-y-1">
            <label className="block text-xs font-semibold text-lime-300">Nombre del canal de Kick</label>
            <input
              type="text"
              required
              value={kickChannel}
              onChange={(e) => setKickChannel(e.target.value)}
              placeholder="ej. westcol, xqc..."
              className="w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
            />
          </div>
          <button
            type="submit"
            disabled={kickSyncing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-lime-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-lime-300 disabled:opacity-50"
          >
            <Tv className="h-3.5 w-3.5" />
            {kickSyncing ? "Buscando directos..." : "Traer directos de Kick"}
          </button>
        </form>
      )}

      {activePanel === "chat_rec" && (
        <div className="glass-card rounded-2xl p-5 space-y-3">
          <div className="text-xs font-semibold text-amber-300">
            Si vas a hacer directo con OBS, activa esto antes de empezar para guardar las reacciones del chat en vivo:
          </div>
          <form onSubmit={(e) => void handleStartLiveChat(e)} className="flex flex-wrap items-end gap-2.5">
            <div>
              <label className="block text-xs text-zinc-400">Plataforma</label>
              <select
                value={chatPlatform}
                onChange={(e) => setChatPlatform(e.target.value as "kick" | "twitch")}
                className="mt-1 rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
              >
                <option value="kick">Kick</option>
                <option value="twitch">Twitch</option>
              </select>
            </div>
            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs text-zinc-400">Tu canal en directo</label>
              <input
                type="text"
                required
                value={chatChannel}
                onChange={(e) => setChatChannel(e.target.value)}
                placeholder="Nombre de tu canal"
                className="mt-1 w-full rounded-lg border border-zinc-800 bg-[#090C11] px-3 py-2 text-xs text-zinc-200"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300"
            >
              <Radio className="h-3.5 w-3.5" /> Empezar a grabar chat
            </button>
          </form>

          {liveSessions.map((s) => (
            <div
              key={s.sessionId}
              className="flex items-center justify-between rounded-lg border border-zinc-800 bg-black/40 px-3 py-2 text-xs"
            >
              <span>
                Grabando <strong className="text-amber-300">{s.sessionId}</strong> · {s.messagesCaptured} mensajes
              </span>
              <button
                type="button"
                onClick={async () => {
                  await api.stopLiveChat(s.sessionId);
                  await loadChatSessions();
                }}
                className="inline-flex items-center gap-1 rounded bg-rose-500/20 px-2.5 py-1 text-[11px] text-rose-200"
              >
                <Square className="h-3 w-3" /> Detener
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Filtros y Buscador */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          {(
            [
              { id: "", label: `Todos (${total})` },
              { id: "twitch", label: "Twitch" },
              { id: "kick", label: "Kick" },
              { id: "local", label: "Grabaciones PC" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setPlatformFilter(tab.id)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                platformFilter === tab.id
                  ? "bg-white/15 text-white ring-1 ring-white/20"
                  : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar directo o juego..."
              className="w-64 rounded-full border border-white/10 bg-[#10141C] pl-8 pr-3.5 py-1.5 text-xs text-zinc-200 focus:border-cyan-400/50 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadVods()}
            className="rounded-full border border-white/10 bg-[#10141C] p-2 text-zinc-400 hover:text-white"
            title="Actualizar"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Tarjetas de Directos */}
      {vods.length === 0 ? (
        <div className="glass-card flex flex-col items-center justify-center rounded-2xl py-16 text-center px-6">
          <Film className="h-11 w-11 text-cyan-400/70" />
          <h3 className="mt-3 text-base font-bold text-white">Aún no has añadido ningún directo</h3>
          <p className="mt-1 max-w-md text-xs text-zinc-400">
            Pulsa arriba en <strong>«Vídeo de mi PC»</strong> para abrir una grabación de OBS o en <strong>«Pegar Enlace»</strong> para traer un directo de Twitch o Kick.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {vods.map((vod) => {
            const pBadge = PLATFORM_STYLE[vod.platform];
            const st = STATUS_LABELS[vod.status];
            const liveJob = activeJobsByVod[vod.id];
            const isBusy = BUSY_STATUSES.has(vod.status);
            const isReadyForStudio =
              vod.status === "awaiting_review" || vod.status === "ready" || vod.status === "published";

            return (
              <article
                key={vod.id}
                className="glass-card glass-card-hover group flex flex-col overflow-hidden rounded-2xl"
              >
                <div className="relative aspect-video w-full bg-[#07090D] overflow-hidden">
                  {vod.thumbnailUrl ? (
                    <img
                      src={vod.thumbnailUrl}
                      alt={vod.title}
                      className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#121826] to-[#080A0F] text-zinc-500">
                      <img src="./logo.png" alt="" className="h-12 w-12 opacity-60" />
                    </div>
                  )}

                  <span
                    className={`absolute left-3 top-3 rounded-full border px-2.5 py-0.5 text-[10px] font-bold backdrop-blur-md ${pBadge.cls}`}
                  >
                    {pBadge.label}
                  </span>

                  <span className="absolute bottom-2.5 right-2.5 rounded-md bg-black/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                    {formatDuration(vod.durationSec)}
                  </span>
                </div>

                <div className="flex flex-1 flex-col justify-between p-4 space-y-3.5">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-cyan-300">{vod.channel}</span>
                      <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${st.cls}`}>
                        {st.label}
                      </span>
                    </div>
                    <h3 className="mt-1.5 line-clamp-2 text-sm font-bold text-white" title={vod.title}>
                      {vod.title}
                    </h3>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                      <span>{vod.game ?? "Categoría general"}</span>
                      <span>·</span>
                      <span>{formatRelativeDate(vod.recordedAt ?? vod.createdAt)}</span>
                    </div>

                    {vod.error && (
                      <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-950/40 p-2 text-[11px] text-rose-200 line-clamp-2">
                        {vod.error}
                      </div>
                    )}

                    {(isBusy || (liveJob && liveJob.status === "running")) && (
                      <div className="mt-3 space-y-1.5">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                          <div
                            style={{ width: `${Math.max(10, Math.round((liveJob?.progress ?? 0.15) * 100))}%` }}
                            className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-indigo-400 to-fuchsia-400 transition-all duration-300"
                          />
                        </div>
                        <div className="truncate text-[11px] text-cyan-300">{liveJob?.message ?? st.label}</div>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] pt-3">
                    {isReadyForStudio ? (
                      <button
                        type="button"
                        onClick={() => onOpenInStudio(vod.id)}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 px-3 py-2 text-xs font-bold text-slate-950 shadow hover:opacity-95"
                      >
                        <Clapperboard className="h-3.5 w-3.5" />
                        Ver y Editar Clips →
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={async () => {
                          try {
                            await api.enqueueIngest(vod.id);
                            await loadVods();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : String(err));
                          }
                        }}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 px-3 py-2 text-xs font-bold text-white shadow hover:opacity-95 disabled:opacity-40"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {isBusy ? "Buscando momentos..." : "Buscar Mejores Momentos"}
                      </button>
                    )}

                    <div className="flex items-center gap-1">
                      {vod.vodUrl && (
                        <button
                          type="button"
                          onClick={() => void openExternalUrl(vod.vodUrl!)}
                          title="Ver vídeo original"
                          className="rounded-lg p-2 text-zinc-400 hover:bg-white/10 hover:text-white"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteVod(vod.id);
                          await loadVods();
                        }}
                        title="Quitar de la lista"
                        className="rounded-lg p-2 text-zinc-500 hover:bg-rose-950/60 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
