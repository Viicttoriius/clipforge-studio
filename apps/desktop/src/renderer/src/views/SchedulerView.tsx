import { useCallback, useEffect, useMemo, useState } from "react";
import type { PlatformConnectionPublic, PublishJob, PublishPlatformId } from "@clipforge/shared";
import {
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Link2Off,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { api, openExternalUrl } from "../lib/api.js";
import { formatRelativeDate } from "../lib/format.js";

interface Props {
  refreshToken: number;
}

const PLATFORM_META: Record<
  PublishPlatformId,
  { title: string; subtitle: string; badgeCls: string; consoleUrl: string }
> = {
  youtube: {
    title: "YouTube Data API v3",
    subtitle: "Shorts 9:16 + Capítulos Largos 16:9 · Resumable 8MB + publishAt nativo",
    badgeCls: "border-red-500/40 bg-red-500/15 text-red-200",
    consoleUrl: "https://console.cloud.google.com/apis/credentials",
  },
  tiktok: {
    title: "TikTok Content Posting API v2",
    subtitle: "Verticales 9:16 · OAuth PKCE + subida privada SELF_ONLY",
    badgeCls: "border-cyan-500/40 bg-cyan-500/15 text-cyan-200",
    consoleUrl: "https://developers.tiktok.com/apps/",
  },
  instagram: {
    title: "Instagram Graph API (Reels)",
    subtitle: "Reels Resumable v21.0 · Meta Creator / Business Account",
    badgeCls: "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-200",
    consoleUrl: "https://developers.facebook.com/apps/",
  },
};

function startOfWeekMonday(base: Date): Date {
  const d = new Date(base);
  const day = d.getDay(); // 0=Dom .. 6=Sáb
  const diff = day === 0 ? -6 : 1 - day;
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + diff);
  return d;
}

export function SchedulerView({ refreshToken }: Props) {
  const [connections, setConnections] = useState<PlatformConnectionPublic[]>([]);
  const [jobs, setJobs] = useState<PublishJob[]>([]);
  const [editingPlatform, setEditingPlatform] = useState<PublishPlatformId | null>(null);
  const [clientIdDraft, setClientIdDraft] = useState("");
  const [clientSecretDraft, setClientSecretDraft] = useState("");
  const [weekOffset, setWeekOffset] = useState(0);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [cRes, jRes] = await Promise.all([api.listOAuthConnections(), api.listPublishJobs()]);
      setConnections(cRes.items);
      setJobs(jRes.items);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshToken]);

  const handleSaveClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlatform || !clientIdDraft.trim()) return;
    setError(null);
    try {
      const res = await api.saveOAuthConfig(editingPlatform, {
        clientId: clientIdDraft.trim(),
        ...(clientSecretDraft.trim() ? { clientSecret: clientSecretDraft.trim() } : {}),
      });
      setConnections(res.items);
      setClientIdDraft("");
      setClientSecretDraft("");
      setEditingPlatform(null);
      setFeedback(`Credenciales OAuth de ${editingPlatform.toUpperCase()} cifradas en la bóveda AES-256-GCM.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConnectOAuth = async (platform: PublishPlatformId) => {
    setError(null);
    try {
      const { authorizeUrl } = await api.startOAuthFlow(platform);
      await openExternalUrl(authorizeUrl);
      setFeedback(
        `Flujo OAuth PKCE de ${platform.toUpperCase()} abierto en tu navegador. Al autorizar se conectará automáticamente aquí.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDisconnect = async (platform: PublishPlatformId) => {
    try {
      const res = await api.disconnectOAuth(platform, false);
      setConnections(res.items);
      setFeedback(`Sesión OAuth de ${platform.toUpperCase()} desconectada.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDispatch = async (jobId: string, dryRun: boolean) => {
    setBusyJobId(jobId);
    setError(null);
    setFeedback(null);
    try {
      const updated = await api.dispatchPublishJob(jobId, dryRun);
      setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
      if (updated.status === "failed") {
        setError(updated.error ?? "Fallo durante la subida");
      } else {
        setFeedback(
          dryRun
            ? `Dry-Run completado sin errores para "${updated.metadata.title}".`
            : `Subida finalizada (${updated.status}): ${updated.externalUrl ?? ""}`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyJobId(null);
    }
  };

  const handleCancel = async (jobId: string) => {
    try {
      const updated = await api.cancelPublishJob(jobId);
      setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // Construcción de los 7 días de la semana seleccionada
  const weekDays = useMemo(() => {
    const base = new Date();
    base.setDate(base.getDate() + weekOffset * 7);
    const monday = startOfWeekMonday(base);
    return Array.from({ length: 7 }, (_, i) => {
      const day = new Date(monday);
      day.setDate(monday.getDate() + i);
      const ymd = day.toISOString().slice(0, 10);
      const dayJobs = jobs.filter((j) => (j.scheduledAt ?? j.createdAt).slice(0, 10) === ymd);
      return { date: day, ymd, jobs: dayJobs };
    });
  }, [jobs, weekOffset]);

  return (
    <div className="space-y-6">
      {/* Cabecera */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Calendario de Publicación & Bóveda OAuth</h1>
          <p className="mt-1 text-xs text-zinc-400">
            Tokens OAuth cifrados con AES-256-GCM y publicación protegida por aprobación humana obligatoria (`private`, `unlisted` o `scheduled`).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            Bloqueo SQL + API activo: 0 publicaciones públicas sin revisión
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="rounded border border-zinc-800 bg-[#11141A] p-1.5 text-zinc-400 hover:text-zinc-200"
            title="Refrescar"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded border border-rose-500/40 bg-rose-950/40 px-3.5 py-2 text-xs text-rose-200">{error}</div>
      )}
      {feedback && (
        <div className="rounded border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2 text-xs text-emerald-200">
          {feedback}
        </div>
      )}

      {/* 1) Tarjetas de Conexión OAuth */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {connections.map((conn) => {
          const meta = PLATFORM_META[conn.platform];
          const isConnected = conn.status === "connected";
          return (
            <div
              key={conn.platform}
              className="flex flex-col justify-between rounded-lg border border-zinc-800/90 bg-[#11141A] p-4 space-y-3"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${meta.badgeCls}`}>
                    {meta.title}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 font-mono text-[10px] ${
                      isConnected
                        ? "text-emerald-400"
                        : conn.hasClientCredentials
                          ? "text-amber-300"
                          : "text-zinc-500"
                    }`}
                  >
                    <Lock className="h-3 w-3" />
                    {isConnected
                      ? conn.accountName ?? "CONECTADO"
                      : conn.hasClientCredentials
                        ? "CLIENT ID GUARDADO"
                        : "SIN CONFIGURAR"}
                  </span>
                </div>

                <p className="text-xs text-zinc-400">{meta.subtitle}</p>

                <div className="flex items-center justify-between gap-1 rounded border border-zinc-800 bg-[#0B0D10] px-2 py-1 font-mono text-[10px] text-zinc-500">
                  <span className="truncate" title={conn.redirectUri}>
                    Callback: {conn.redirectUri}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(conn.redirectUri);
                      setFeedback(`Redirect URI copiada: ${conn.redirectUri}`);
                    }}
                    title="Copiar Redirect URI"
                    className="text-zinc-400 hover:text-cyan-300"
                  >
                    <ClipboardCopy className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setEditingPlatform(editingPlatform === conn.platform ? null : conn.platform);
                    setClientIdDraft("");
                    setClientSecretDraft("");
                  }}
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                >
                  <KeyRound className="h-3 w-3" />
                  {conn.hasClientCredentials ? "Editar Client ID" : "Configurar Client ID"}
                </button>

                <div className="flex items-center gap-1.5">
                  {conn.hasClientCredentials && (
                    <button
                      type="button"
                      onClick={() => void handleConnectOAuth(conn.platform)}
                      className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      {isConnected ? "Reconectar OAuth" : "Conectar OAuth"}
                    </button>
                  )}
                  {isConnected && (
                    <button
                      type="button"
                      onClick={() => void handleDisconnect(conn.platform)}
                      title="Revocar tokens locales"
                      className="rounded border border-rose-500/30 bg-rose-950/30 p-1 text-rose-300 hover:bg-rose-950/60"
                    >
                      <Link2Off className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </section>

      {/* Formulario desplegable de credenciales OAuth cifradas */}
      {editingPlatform && (
        <form
          onSubmit={(e) => void handleSaveClient(e)}
          className="rounded-lg border border-cyan-500/30 bg-[#11141A] p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-cyan-300">
              Guardar credenciales OAuth de {PLATFORM_META[editingPlatform].title} (AES-256-GCM)
            </span>
            <button
              type="button"
              onClick={() => void openExternalUrl(PLATFORM_META[editingPlatform].consoleUrl)}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-cyan-300"
            >
              Abrir consola de desarrollador <ExternalLink className="h-3 w-3" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <input
              type="text"
              required
              value={clientIdDraft}
              onChange={(e) => setClientIdDraft(e.target.value)}
              placeholder="Client ID / Client Key"
              className="rounded border border-zinc-800 bg-[#0B0D10] px-3 py-1.5 font-mono text-xs text-zinc-200"
            />
            <input
              type="password"
              value={clientSecretDraft}
              onChange={(e) => setClientSecretDraft(e.target.value)}
              placeholder="Client Secret (opcional en PKCE Desktop)"
              className="rounded border border-zinc-800 bg-[#0B0D10] px-3 py-1.5 font-mono text-xs text-zinc-200"
            />
            <button
              type="submit"
              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-4 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
            >
              Cifrar y Guardar en Bóveda Local
            </button>
          </div>
        </form>
      )}

      {/* 2) Calendario Semanal Visual */}
      <section className="rounded-lg border border-zinc-800/90 bg-[#11141A] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <CalendarClock className="h-4 w-4 text-cyan-400" />
            Calendario Semanal de Publicaciones
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setWeekOffset((w) => w - 1)}
              className="rounded border border-zinc-800 bg-[#0B0D10] p-1 text-zinc-400 hover:text-zinc-200"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setWeekOffset(0)}
              className="rounded border border-zinc-800 bg-[#0B0D10] px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:text-white"
            >
              Esta semana
            </button>
            <button
              type="button"
              onClick={() => setWeekOffset((w) => w + 1)}
              className="rounded border border-zinc-800 bg-[#0B0D10] p-1 text-zinc-400 hover:text-zinc-200"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-7">
          {weekDays.map((d) => {
            const isToday = d.ymd === new Date().toISOString().slice(0, 10);
            return (
              <div
                key={d.ymd}
                className={`min-h-[120px] rounded border p-2.5 space-y-2 ${
                  isToday ? "border-cyan-500/50 bg-cyan-500/5" : "border-zinc-800/80 bg-[#0B0D10]"
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[10px]">
                  <span className={isToday ? "text-cyan-300 font-bold" : "text-zinc-400"}>
                    {d.date.toLocaleDateString("es-ES", { weekday: "short", day: "2-digit", month: "short" })}
                  </span>
                  {d.jobs.length > 0 && (
                    <span className="rounded bg-zinc-800 px-1.5 text-zinc-300">{d.jobs.length}</span>
                  )}
                </div>

                <div className="space-y-1.5">
                  {d.jobs.map((j) => (
                    <div
                      key={j.id}
                      className="rounded border border-zinc-800 bg-[#12161E] p-1.5 text-[10px] space-y-0.5"
                    >
                      <div className="font-mono text-[9px] uppercase text-amber-300">
                        {j.target} · {j.privacy}
                      </div>
                      <div className="truncate font-medium text-zinc-200" title={j.metadata.title}>
                        {j.metadata.title}
                      </div>
                      <div className="font-mono text-[9px] text-cyan-400">{j.status}</div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3) Cola Detallada y Controles de Despacho */}
      <section className="space-y-2">
        <div className="text-xs font-semibold text-zinc-300">Cola de Trabajos Aprobados ({jobs.length})</div>
        {jobs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-[#11141A]/70 p-10 text-center text-xs text-zinc-500">
            Aprueba un Short 9:16 o un Capítulo Largo 16:9 desde el <strong>Review Studio</strong> para encolarlo aquí.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-zinc-800 bg-[#11141A]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0D1015] font-mono text-[11px] text-zinc-400">
                <tr>
                  <th className="px-4 py-2.5">Título & Capítulos</th>
                  <th className="px-4 py-2.5">Destino</th>
                  <th className="px-4 py-2.5">Privacidad</th>
                  <th className="px-4 py-2.5">Estado</th>
                  <th className="px-4 py-2.5">Fecha objetivo</th>
                  <th className="px-4 py-2.5 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {jobs.map((j) => {
                  const isBusy = busyJobId === j.id;
                  const canDispatch = j.status !== "published" && j.status !== "cancelled" && j.status !== "uploading";
                  return (
                    <tr key={j.id}>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-zinc-100">{j.metadata.title}</div>
                        {j.metadata.chapters.length > 0 && (
                          <div className="font-mono text-[10px] text-zinc-500">
                            {j.metadata.chapters.length} capítulos YouTube + miniatura
                          </div>
                        )}
                        {j.error && <div className="mt-1 text-[11px] text-rose-300">{j.error}</div>}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-zinc-300">{j.target}</td>
                      <td className="px-4 py-2.5 font-mono text-amber-300">{j.privacy}</td>
                      <td className="px-4 py-2.5 font-mono text-cyan-300">{j.status}</td>
                      <td className="px-4 py-2.5 text-zinc-400">
                        {formatRelativeDate(j.scheduledAt ?? j.createdAt)}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center justify-end gap-1.5">
                          {j.externalUrl && (
                            <button
                              type="button"
                              onClick={() => void openExternalUrl(j.externalUrl!)}
                              title="Abrir enlace publicado"
                              className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-200 hover:bg-emerald-500/20"
                            >
                              <ExternalLink className="h-3 w-3" /> Ver
                            </button>
                          )}
                          {canDispatch && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDispatch(j.id, true)}
                                title="Verificar render + metadatos sin llamar a la API externa"
                                className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
                              >
                                <FlaskConical className="h-3 w-3" /> Dry-Run
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDispatch(j.id, false)}
                                className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
                              >
                                <Send className="h-3 w-3" /> {isBusy ? "Subiendo..." : "Subir Ahora"}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleCancel(j.id)}
                                title="Cancelar"
                                className="rounded p-1 text-zinc-500 hover:bg-rose-950/50 hover:text-rose-300"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
