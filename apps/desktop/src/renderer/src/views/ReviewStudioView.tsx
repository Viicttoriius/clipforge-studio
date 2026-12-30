import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ClipCandidate,
  HypeWindow,
  PublishTarget,
  SceneTemplate,
  SubtitleWord,
  TranscriptSegment,
  Vod,
  VodLongformProject,
  VodTimeline,
} from "@clipforge/shared";
import {
  AudioWaveform,
  Check,
  ClipboardCopy,
  Film,
  Flame,
  Image as ImageIcon,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Save,
  Scissors,
  Smartphone,
  Sparkles,
  Wand2,
} from "lucide-react";
import { HypeTimeline } from "../components/HypeTimeline.js";
import { api } from "../lib/api.js";
import { formatDuration } from "../lib/format.js";

interface Props {
  selectedVodId: string | null;
  onSelectVodId: (id: string) => void;
}

export function ReviewStudioView({ selectedVodId, onSelectVodId }: Props) {
  const [studioTab, setStudioTab] = useState<"shorts" | "longform">("shorts");
  const [vods, setVods] = useState<Vod[]>([]);
  const [templates, setTemplates] = useState<SceneTemplate[]>([]);
  const [timeline, setTimeline] = useState<VodTimeline | null>(null);
  const [hypeWindows, setHypeWindows] = useState<HypeWindow[]>([]);
  const [clips, setClips] = useState<ClipCandidate[]>([]);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [mediaKind, setMediaKind] = useState<"video" | "audio" | null>(null);

  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [monitorMode, setMonitorMode] = useState<"source" | "rendered_9x16">("source");
  const [editingSubs, setEditingSubs] = useState(false);
  const [subWordsDraft, setSubWordsDraft] = useState<SubtitleWord[]>([]);

  const [titleDraft, setTitleDraft] = useState("");
  const [descDraft, setDescDraft] = useState("");
  const [tagsDraft, setTagsDraft] = useState("");
  const [templateDraft, setTemplateDraft] = useState<string>("");
  const [renderingVertical, setRenderingVertical] = useState(false);

  // Configuración de Aprobación y Programación (Fase 4)
  const [publishTarget, setPublishTarget] = useState<PublishTarget>("youtube_shorts");
  const [publishPrivacy, setPublishPrivacy] = useState<"private" | "unlisted" | "scheduled">("private");
  const [scheduledLocalDt, setScheduledLocalDt] = useState("");
  const [generatingSeo, setGeneratingSeo] = useState(false);

  // Estado Longform (YouTube 16:9)
  const [longform, setLongform] = useState<VodLongformProject | null>(null);
  const [longformTitle, setLongformTitle] = useState("");
  const [longformPrivacy, setLongformPrivacy] = useState<"private" | "unlisted" | "scheduled">("private");
  const [minSilenceCutSec, setMinSilenceCutSec] = useState(5);
  const [planningLongform, setPlanningLongform] = useState(false);
  const [renderingLongform, setRenderingLongform] = useState(false);

  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopClip, setLoopClip] = useState(true);
  const [rerunningAi, setRerunningAi] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mediaRef = useRef<HTMLMediaElement | null>(null);

  useEffect(() => {
    void Promise.all([api.listVods(), api.listTemplates()])
      .then(([vRes, tRes]) => {
        setVods(vRes.items);
        setTemplates(tRes.items);
        if (!selectedVodId && vRes.items[0]) {
          const analyzed = vRes.items.find((v) => v.status === "awaiting_review") ?? vRes.items[0];
          onSelectVodId(analyzed.id);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [selectedVodId, onSelectVodId]);

  const loadVodBundle = useCallback(async (vodId: string, keepClipId?: string | null) => {
    try {
      const [bundle, lf] = await Promise.all([api.getVodTimeline(vodId), api.getLongform(vodId)]);
      setTimeline(bundle.timeline);
      setHypeWindows(bundle.hypeWindows);
      setClips(bundle.clips);
      setSegments(bundle.segments);
      setMediaKind(bundle.mediaKind);
      setLongform(lf.project);
      setLongformTitle(bundle.vod.title.slice(0, 100));
      const nextClip =
        (keepClipId ? bundle.clips.find((c) => c.id === keepClipId) : null) ?? bundle.clips[0] ?? null;
      setSelectedClipId(nextClip?.id ?? null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (selectedVodId) {
      void loadVodBundle(selectedVodId);
    }
  }, [selectedVodId, loadVodBundle]);

  const selectedClip = useMemo(
    () => clips.find((c) => c.id === selectedClipId) ?? null,
    [clips, selectedClipId],
  );

  const linkedWindow = useMemo(
    () => (selectedClip?.hypeWindowId ? hypeWindows.find((w) => w.id === selectedClip.hypeWindowId) ?? null : null),
    [selectedClip, hypeWindows],
  );

  // Extrae las palabras originales de faster-whisper dentro del rango del clip
  const originalClipWords = useMemo<SubtitleWord[]>(() => {
    if (!selectedClip) return [];
    const out: SubtitleWord[] = [];
    for (const seg of segments) {
      if (seg.endSec < selectedClip.startSec || seg.startSec > selectedClip.endSec) continue;
      if (seg.words.length > 0) {
        for (const w of seg.words) {
          if (w.end >= selectedClip.startSec - 0.05 && w.start <= selectedClip.endSec + 0.05) {
            out.push({ start: w.start, end: w.end, word: w.word, confidence: w.confidence });
          }
        }
      } else {
        const toks = seg.text.split(/\s+/).filter(Boolean);
        const s0 = Math.max(selectedClip.startSec, seg.startSec);
        const s1 = Math.min(selectedClip.endSec, Math.max(s0 + 0.3, seg.endSec));
        const step = (s1 - s0) / Math.max(1, toks.length);
        toks.forEach((tok, idx) => {
          out.push({
            start: Math.round((s0 + idx * step) * 1000) / 1000,
            end: Math.round((s0 + (idx + 1) * step) * 1000) / 1000,
            word: tok,
          });
        });
      }
    }
    return out;
  }, [segments, selectedClip]);

  useEffect(() => {
    if (!selectedClip) return;
    setTitleDraft(selectedClip.title);
    setDescDraft(selectedClip.description);
    setTagsDraft(selectedClip.hashtags.join(", "));
    setTemplateDraft(selectedClip.templateId ?? "");
    setSubWordsDraft(selectedClip.wordsOverride ?? originalClipWords);
    setMonitorMode(selectedClip.renderPath ? "rendered_9x16" : "source");
    if (mediaRef.current && !selectedClip.renderPath) {
      mediaRef.current.currentTime = selectedClip.startSec;
      setCurrentTimeSec(selectedClip.startSec);
    }
  }, [selectedClip, originalClipWords]);

  const seekTo = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, sec);
      if (mediaRef.current) {
        if (monitorMode === "rendered_9x16" && selectedClip) {
          mediaRef.current.currentTime = Math.max(0, clamped - selectedClip.startSec);
        } else {
          mediaRef.current.currentTime = clamped;
        }
      }
      setCurrentTimeSec(clamped);
    },
    [monitorMode, selectedClip],
  );

  const handleTimeUpdate = () => {
    const el = mediaRef.current;
    if (!el) return;
    if (monitorMode === "rendered_9x16" && selectedClip) {
      setCurrentTimeSec(selectedClip.startSec + el.currentTime);
      return;
    }
    const t = el.currentTime;
    setCurrentTimeSec(t);
    if (loopClip && selectedClip && t >= selectedClip.endSec) {
      el.currentTime = selectedClip.startSec;
    }
  };

  const togglePlay = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    if (el.paused) {
      if (
        monitorMode === "source" &&
        selectedClip &&
        (el.currentTime < selectedClip.startSec || el.currentTime >= selectedClip.endSec)
      ) {
        el.currentTime = selectedClip.startSec;
      }
      void el.play();
    } else {
      el.pause();
    }
  }, [monitorMode, selectedClip]);

  // Atajos de teclado intuitivos estilo editor (Espacio: Play/Pausa, Flechas: ±2s)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        seekTo(Math.max(0, currentTimeSec - 2));
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        seekTo(currentTimeSec + 2);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, seekTo, currentTimeSec]);

  const handleTrim = async (startDeltaSec: number, endDeltaSec: number) => {
    if (!selectedClip) return;
    try {
      const updated = await api.trimClip(selectedClip.id, { startDeltaSec, endDeltaSec });
      setClips((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setMonitorMode("source");
      if (startDeltaSec !== 0) seekTo(updated.startSec);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveMetadataAndSubs = async () => {
    if (!selectedClip) return;
    try {
      const hashtags = tagsDraft
        .split(",")
        .map((t) => t.trim().replace(/^#/, ""))
        .filter(Boolean);
      const cleanedWords = subWordsDraft
        .map((w) => ({ ...w, word: w.word.trim() }))
        .filter((w) => w.word.length > 0);
      const updated = await api.updateClip(selectedClip.id, {
        title: titleDraft.trim() || selectedClip.title,
        description: descDraft,
        hashtags,
        templateId: templateDraft || null,
        wordsOverride: editingSubs ? cleanedWords : selectedClip.wordsOverride,
      });
      setClips((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setStatusMsg("Metadatos, plantilla y subtítulos guardados en SQLite.");
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRenderVertical = async () => {
    if (!selectedClip) return;
    setRenderingVertical(true);
    setError(null);
    setStatusMsg(null);
    try {
      if (editingSubs) {
        await handleSaveMetadataAndSubs();
      }
      const res = await api.renderVerticalClip(selectedClip.id, {
        ...(templateDraft ? { templateId: templateDraft } : {}),
        burnSubtitles: true,
      });
      setClips((prev) => prev.map((c) => (c.id === res.clip.id ? res.clip : c)));
      setMonitorMode("rendered_9x16");
      setStatusMsg(
        `Short 9:16 renderizado con ${res.encoderUsed} (${(res.sizeBytes / (1024 * 1024)).toFixed(2)} MB) y subtítulos .ass quemados.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenderingVertical(false);
    }
  };

  const handleRerunAi = async () => {
    if (!selectedVodId) return;
    setRerunningAi(true);
    setError(null);
    try {
      const res = await api.rerunVodAi(selectedVodId);
      await loadVodBundle(selectedVodId);
      setStatusMsg(`IA completada: ${res.clips.length} clips actualizados.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRerunningAi(false);
    }
  };

  const handleGenerateSeoWithAi = async () => {
    if (!selectedClip) return;
    const currentVod = vods.find((v) => v.id === selectedClip.vodId);
    setGeneratingSeo(true);
    setError(null);
    try {
      const transcriptText = subWordsDraft.map((w) => w.word).join(" ") || selectedClip.title;
      const res = await api.executeAi<{
        title: string;
        description: string;
        hashtags: string[];
      }>({
        task: "metadata_generation",
        vodId: selectedClip.vodId,
        language: "es",
        input: {
          clipKind: selectedClip.kind,
          game: currentVod?.game ?? null,
          channel: currentVod?.channel ?? "ClipForge",
          transcript: transcriptText,
          targets: [publishTarget],
        },
      });
      setTitleDraft(res.data.title);
      setDescDraft(res.data.description);
      setTagsDraft(res.data.hashtags.map((h) => h.replace(/^#/, "")).join(", "));
      setStatusMsg(`Metadatos SEO generados con ${res.provider.toUpperCase()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingSeo(false);
    }
  };

  const handleApproveAndScheduleClip = async () => {
    if (!selectedClip) return;
    if (publishPrivacy === "scheduled" && !scheduledLocalDt) {
      setError("Selecciona una fecha y hora para programar la publicación.");
      return;
    }
    try {
      const isoSchedule =
        publishPrivacy === "scheduled" && scheduledLocalDt ? new Date(scheduledLocalDt).toISOString() : null;
      await api.approvePublish({
        clipId: selectedClip.id,
        target: publishTarget,
        privacy: publishPrivacy,
        scheduledAt: isoSchedule,
        metadata: {
          title: (titleDraft.trim() || selectedClip.title).slice(0, 100),
          description: descDraft,
          tags: tagsDraft
            .split(",")
            .map((t) => t.trim().replace(/^#/, ""))
            .filter(Boolean),
          categoryId: "20",
          thumbnailPath: null,
          madeForKids: false,
          chapters: [],
        },
      });
      if (selectedVodId) await loadVodBundle(selectedVodId, selectedClip.id);
      setStatusMsg(`Clip aprobado y encolado en Scheduler (${publishTarget} · ${publishPrivacy}).`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApproveLongform = async () => {
    if (!selectedVodId || !longform) return;
    if (longformPrivacy === "scheduled" && !scheduledLocalDt) {
      setError("Selecciona una fecha y hora para programar el Capítulo Largo.");
      return;
    }
    try {
      const isoSchedule =
        longformPrivacy === "scheduled" && scheduledLocalDt ? new Date(scheduledLocalDt).toISOString() : null;
      await api.approveLongformPublish({
        vodId: selectedVodId,
        privacy: longformPrivacy,
        scheduledAt: isoSchedule,
        title: (longformTitle.trim() || "Capítulo completo").slice(0, 100),
        description: "Directo editado automáticamente con ClipForge Studio.",
        tags: [],
      });
      setStatusMsg(`Capítulo Largo aprobado y encolado para YouTube (${longformPrivacy}) con capítulos y miniatura.`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // Acciones Longform (YouTube 16:9)
  const handlePlanLongform = async () => {
    if (!selectedVodId) return;
    setPlanningLongform(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await api.planLongform(selectedVodId, minSilenceCutSec);
      setLongform(res.project);
      setStatusMsg(
        `Plan de Capítulo Largo generado: ahorra ${formatDuration(res.project.savedSilenceSec)} de silencios/BRB + ${res.project.thumbnails.length} miniaturas evaluadas.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanningLongform(false);
    }
  };

  const handleSelectThumbnail = async (index: number) => {
    if (!selectedVodId) return;
    try {
      const res = await api.selectLongformThumbnail(selectedVodId, index);
      setLongform(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRenderLongform = async () => {
    if (!selectedVodId) return;
    setRenderingLongform(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await api.renderLongform(selectedVodId);
      setLongform(res.project);
      setStatusMsg(`Vídeo largo de YouTube renderizado con ${res.project.encoderUsed ?? "FFmpeg"}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenderingLongform(false);
    }
  };

  const copyChaptersToClipboard = () => {
    if (!longform) return;
    const text = longform.chapters.map((c) => `${formatDuration(c.atSec)} ${c.title}`).join("\n");
    void navigator.clipboard.writeText(text);
    setStatusMsg("Timestamps de capítulos copiados al portapapeles para la descripción de YouTube.");
  };

  const sourceStreamUrl = selectedVodId && mediaKind ? api.getVodStreamUrl(selectedVodId) : null;
  const renderedClipUrl =
    selectedClip?.renderPath ? api.getClipRenderStreamUrl(selectedClip.id, selectedClip.updatedAt) : null;

  return (
    <div className="space-y-4">
      {/* Cabecera + selector de modo (Shorts 9:16 vs Capítulo Largo 16:9) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-3">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold text-zinc-100">Estudio de Revisión NLE</h1>
          <div className="inline-flex rounded-md border border-zinc-800 bg-[#0E1116] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setStudioTab("shorts")}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium ${
                studioTab === "shorts" ? "bg-cyan-500/20 text-cyan-200" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Smartphone className="h-3.5 w-3.5" />
              Shorts 9:16 + `.ass`
            </button>
            <button
              type="button"
              onClick={() => setStudioTab("longform")}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium ${
                studioTab === "longform" ? "bg-amber-500/20 text-amber-200" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Film className="h-3.5 w-3.5" />
              Capítulo Largo YouTube (16:9)
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="hidden xl:inline-flex rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[10px] text-zinc-400">
            Atajos: Espacio = Play · ←/→ = ±2s
          </span>
          <select
            value={selectedVodId ?? ""}
            onChange={(e) => onSelectVodId(e.target.value)}
            className="max-w-xs rounded border border-zinc-800 bg-[#11141A] px-3 py-1.5 text-xs text-zinc-200"
          >
            {vods.length === 0 && <option value="">Sin VODs en el Hub</option>}
            {vods.map((v) => (
              <option key={v.id} value={v.id}>
                [{v.platform.toUpperCase()}] {v.title} ({v.status})
              </option>
            ))}
          </select>

          {selectedVodId && hypeWindows.length > 0 && studioTab === "shorts" && (
            <button
              type="button"
              onClick={() => void handleRerunAi()}
              disabled={rerunningAi}
              className="inline-flex items-center gap-1.5 rounded border border-fuchsia-500/40 bg-fuchsia-500/10 px-3 py-1.5 text-xs font-medium text-fuchsia-200 hover:bg-fuchsia-500/20 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {rerunningAi ? "Consultando IA..." : "Re-evaluar IA (±45s)"}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">{error}</div>
      )}
      {statusMsg && (
        <div className="rounded border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          {statusMsg}
        </div>
      )}

      {!timeline ? (
        <div className="rounded-lg border border-dashed border-zinc-800 bg-[#11141A]/70 p-12 text-center">
          <Scissors className="mx-auto h-8 w-8 text-zinc-600" />
          <p className="mt-2 text-sm text-zinc-300">Este VOD aún no tiene análisis de Fase 1</p>
          <p className="mt-1 text-xs text-zinc-500">
            Ve al <strong>VOD Hub</strong> y pulsa <strong>«Analizar (Fase 1 + Hype)»</strong> primero.
          </p>
        </div>
      ) : studioTab === "shorts" ? (
        <>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            {/* Cola izquierda de candidatos */}
            <div className="xl:col-span-3 flex flex-col gap-2 max-h-[460px] overflow-y-auto pr-1">
              <div className="flex items-center justify-between font-mono text-[11px] text-zinc-400 px-1">
                <span>CLIPS ({clips.length})</span>
                <span>CHAT: {timeline.chatCount}</span>
              </div>
              {clips.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedClipId(c.id)}
                  className={`w-full rounded-lg border p-2.5 text-left transition ${
                    c.id === selectedClip?.id
                      ? "border-cyan-500/60 bg-cyan-500/10"
                      : "border-zinc-800 bg-[#11141A] hover:border-zinc-700"
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[10px] text-zinc-400">
                    <span>
                      {formatDuration(c.startSec)} → {formatDuration(c.endSec)}
                    </span>
                    <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
                      <Flame className="h-3 w-3" /> {c.aiScore ?? "--"}
                    </span>
                  </div>
                  <div className="mt-1 line-clamp-2 text-xs font-medium text-zinc-100">{c.title}</div>
                  <div className="mt-1 flex items-center justify-between font-mono text-[10px]">
                    <span className="text-zinc-500">{c.kind.toUpperCase()}</span>
                    <span className={c.renderPath ? "text-emerald-400" : "text-zinc-500"}>
                      {c.renderPath ? "9:16 RENDERED" : c.status.toUpperCase()}
                    </span>
                  </div>
                </button>
              ))}
            </div>

            {/* Monitor central: Origen vs Render 9:16 */}
            <div className="xl:col-span-5 flex flex-col justify-between rounded-lg border border-zinc-800 bg-[#0D1015] p-3 space-y-3">
              <div className="flex items-center justify-between">
                <div className="inline-flex rounded border border-zinc-800 bg-[#090B0E] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setMonitorMode("source")}
                    className={`rounded px-2 py-0.5 ${
                      monitorMode === "source" ? "bg-zinc-800 text-zinc-100" : "text-zinc-500"
                    }`}
                  >
                    Origen Fase 1
                  </button>
                  <button
                    type="button"
                    disabled={!renderedClipUrl}
                    onClick={() => setMonitorMode("rendered_9x16")}
                    className={`rounded px-2 py-0.5 disabled:opacity-40 ${
                      monitorMode === "rendered_9x16" ? "bg-emerald-500/20 text-emerald-200" : "text-zinc-500"
                    }`}
                  >
                    Master 9:16 (.ass)
                  </button>
                </div>

                {selectedClip && (
                  <button
                    type="button"
                    onClick={() => void handleRenderVertical()}
                    disabled={renderingVertical}
                    className="inline-flex items-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    {renderingVertical ? "Renderizando NVENC..." : "Renderizar 9:16 + .ass"}
                  </button>
                )}
              </div>

              <div className="relative flex h-64 w-full items-center justify-center overflow-hidden rounded bg-black">
                {monitorMode === "rendered_9x16" && renderedClipUrl ? (
                  <video
                    key={renderedClipUrl}
                    ref={(el) => {
                      mediaRef.current = el;
                    }}
                    src={renderedClipUrl}
                    controls
                    onTimeUpdate={handleTimeUpdate}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    className="h-full object-contain"
                  />
                ) : sourceStreamUrl && mediaKind === "video" ? (
                  <video
                    key={sourceStreamUrl}
                    ref={(el) => {
                      mediaRef.current = el;
                    }}
                    src={sourceStreamUrl}
                    onTimeUpdate={handleTimeUpdate}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    className="h-full w-full object-contain"
                  />
                ) : sourceStreamUrl && mediaKind === "audio" ? (
                  <div className="flex flex-col items-center justify-center text-center px-6">
                    <AudioWaveform className="h-9 w-9 text-cyan-400" />
                    <div className="mt-2 text-xs font-medium text-zinc-200">
                      Audio Fase 1 listo · Pulsa «Renderizar 9:16 + .ass» para descargar solo este segmento con yt-dlp
                    </div>
                    <audio
                      key={sourceStreamUrl}
                      ref={(el) => {
                        mediaRef.current = el;
                      }}
                      src={sourceStreamUrl}
                      onTimeUpdate={handleTimeUpdate}
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                    />
                  </div>
                ) : (
                  <span className="text-xs text-zinc-500">Medio no disponible</span>
                )}
              </div>

              {/* Transporte + Trim rápido */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="inline-flex items-center gap-1 rounded bg-cyan-500/20 border border-cyan-500/40 px-3 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/30"
                  >
                    {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {isPlaying ? "Pausar" : "Play"}
                  </button>
                  {selectedClip && (
                    <button
                      type="button"
                      onClick={() => seekTo(selectedClip.startSec)}
                      title="Saltar a IN"
                      className="rounded border border-zinc-700 bg-zinc-800 p-1.5 text-zinc-300 hover:bg-zinc-700"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <label className="ml-1 inline-flex items-center gap-1 text-[11px] text-zinc-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={loopClip}
                      onChange={(e) => setLoopClip(e.target.checked)}
                      className="accent-cyan-400"
                    />
                    Loop
                  </label>
                </div>

                {selectedClip && (
                  <div className="flex items-center gap-1 font-mono text-[11px]">
                    <button
                      type="button"
                      onClick={() => void handleTrim(-2, 0)}
                      className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 hover:bg-zinc-700"
                    >
                      IN -2s
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTrim(2, 0)}
                      className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 hover:bg-zinc-700"
                    >
                      IN +2s
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTrim(0, -2)}
                      className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 hover:bg-zinc-700"
                    >
                      OUT -2s
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTrim(0, 2)}
                      className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 hover:bg-zinc-700"
                    >
                      OUT +2s
                    </button>
                  </div>
                )}
              </div>

              {linkedWindow && (
                <div className="grid grid-cols-4 gap-1.5 border-t border-zinc-800/80 pt-2 font-mono text-[10px]">
                  {(
                    [
                      { label: "CHAT VEL", val: linkedWindow.signals.chatVelocity },
                      { label: "EMOTES", val: linkedWindow.signals.emoteDensity },
                      { label: "AUDIO RMS", val: linkedWindow.signals.audioRms },
                      { label: "KEYWORDS", val: linkedWindow.signals.keywords },
                    ] as const
                  ).map((sig) => (
                    <div key={sig.label} className="rounded bg-[#11141A] px-2 py-1 border border-zinc-800/70">
                      <div className="text-zinc-500">{sig.label}</div>
                      <div className="text-cyan-300 font-semibold">{Math.round(sig.val * 100)}%</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Inspector derecho: Editor de Subtítulos en Vivo + Metadatos */}
            <div className="xl:col-span-4 flex flex-col justify-between rounded-lg border border-zinc-800 bg-[#11141A] p-3.5 space-y-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200">
                    Subtítulos `.ass` ({subWordsDraft.length} palabras)
                  </span>
                  <div className="flex items-center gap-1.5">
                    {editingSubs && (
                      <button
                        type="button"
                        onClick={() => setSubWordsDraft(originalClipWords)}
                        className="text-[10px] text-zinc-400 hover:text-zinc-200"
                      >
                        Restaurar ASR
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setEditingSubs((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] ${
                        editingSubs
                          ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                          : "border-zinc-700 bg-zinc-800 text-zinc-300"
                      }`}
                    >
                      <Pencil className="h-3 w-3" />
                      {editingSubs ? "Editando en vivo" : "Editar palabras"}
                    </button>
                  </div>
                </div>

                <div className="max-h-36 overflow-y-auto rounded border border-zinc-800 bg-[#0B0D10] p-2.5 text-xs leading-relaxed">
                  {subWordsDraft.length === 0 ? (
                    <span className="text-zinc-500">Sin palabras detectadas en este clip.</span>
                  ) : editingSubs ? (
                    <div className="flex flex-wrap gap-1">
                      {subWordsDraft.map((w, idx) => (
                        <input
                          key={`${w.start}-${idx}`}
                          type="text"
                          value={w.word}
                          onChange={(e) =>
                            setSubWordsDraft((prev) =>
                              prev.map((item, j) => (j === idx ? { ...item, word: e.target.value } : item)),
                            )
                          }
                          style={{ width: `${Math.max(3, w.word.length + 1)}ch` }}
                          className="rounded border border-zinc-700 bg-[#141922] px-1 py-0.5 font-mono text-xs text-amber-200 focus:border-amber-400 focus:outline-none"
                        />
                      ))}
                    </div>
                  ) : (
                    subWordsDraft.map((w, wi) => {
                      const active = currentTimeSec >= w.start && currentTimeSec <= w.end + 0.12;
                      return (
                        <button
                          key={`${w.start}-${wi}`}
                          type="button"
                          onClick={() => seekTo(w.start)}
                          className={`mr-1 rounded px-0.5 transition ${
                            active
                              ? "bg-amber-400 text-black font-semibold"
                              : "text-zinc-300 hover:bg-zinc-800 hover:text-cyan-200"
                          }`}
                        >
                          {w.word}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {selectedClip && (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    placeholder="Título del Short / Reel"
                    className="w-full rounded border border-zinc-800 bg-[#0B0D10] px-2.5 py-1.5 text-xs text-zinc-100"
                  />
                  <textarea
                    rows={2}
                    value={descDraft}
                    onChange={(e) => setDescDraft(e.target.value)}
                    placeholder="Descripción"
                    className="w-full rounded border border-zinc-800 bg-[#0B0D10] px-2.5 py-1.5 text-xs text-zinc-300"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={tagsDraft}
                      onChange={(e) => setTagsDraft(e.target.value)}
                      placeholder="hashtags separados por coma"
                      className="rounded border border-zinc-800 bg-[#0B0D10] px-2.5 py-1.5 font-mono text-[11px] text-zinc-200"
                    />
                    <select
                      value={templateDraft}
                      onChange={(e) => setTemplateDraft(e.target.value)}
                      className="rounded border border-zinc-800 bg-[#0B0D10] px-2 py-1.5 text-xs text-zinc-200"
                    >
                      <option value="">Plantilla 9:16 automática</option>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} {t.game ? `(${t.game})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <select
                      value={publishTarget}
                      onChange={(e) => setPublishTarget(e.target.value as PublishTarget)}
                      className="rounded border border-zinc-800 bg-[#0B0D10] px-2 py-1.5 text-xs text-zinc-200"
                    >
                      <option value="youtube_shorts">YouTube Shorts</option>
                      <option value="tiktok">TikTok (SELF_ONLY)</option>
                      <option value="instagram_reels">Instagram Reels</option>
                      <option value="youtube">YouTube 16:9</option>
                    </select>

                    <select
                      value={publishPrivacy}
                      onChange={(e) =>
                        setPublishPrivacy(e.target.value as "private" | "unlisted" | "scheduled")
                      }
                      className="rounded border border-zinc-800 bg-[#0B0D10] px-2 py-1.5 text-xs text-amber-200"
                    >
                      <option value="private">Privado (revisión segura)</option>
                      <option value="unlisted">Oculto (Unlisted)</option>
                      <option value="scheduled">Programar fecha/hora</option>
                    </select>
                  </div>

                  {publishPrivacy === "scheduled" && (
                    <input
                      type="datetime-local"
                      value={scheduledLocalDt}
                      onChange={(e) => setScheduledLocalDt(e.target.value)}
                      className="w-full rounded border border-amber-500/40 bg-[#0B0D10] px-2.5 py-1.5 font-mono text-xs text-amber-200"
                    />
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleSaveMetadataAndSubs()}
                        className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                      >
                        <Save className="h-3.5 w-3.5" />
                        Guardar
                      </button>
                      <button
                        type="button"
                        disabled={generatingSeo}
                        onClick={() => void handleGenerateSeoWithAi()}
                        title="Generar título, descripción y hashtags con IA"
                        className="inline-flex items-center gap-1 rounded border border-fuchsia-500/40 bg-fuchsia-500/10 px-2.5 py-1.5 text-xs text-fuchsia-200 hover:bg-fuchsia-500/20 disabled:opacity-40"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {generatingSeo ? "IA..." : "SEO IA"}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleApproveAndScheduleClip()}
                      className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Aprobar y Programar
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <HypeTimeline
            timeline={timeline}
            hypeWindows={hypeWindows}
            selectedClip={selectedClip}
            currentTimeSec={currentTimeSec}
            onSeek={seekTo}
          />
        </>
      ) : (
        /* ── MODO 2: PIPELINE DE CAPÍTULOS LARGOS (YOUTUBE 16:9) ── */
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-[#11141A] p-4">
            <div className="flex flex-wrap items-center gap-4">
              <div>
                <div className="text-xs font-semibold text-zinc-100">
                  Corte automático de silencios/BRB + Auto-Teaser + Capítulos + 5 Miniaturas
                </div>
                <div className="text-[11px] text-zinc-400">
                  Elimina pausas largas, abre el vídeo con el mayor pico Hype Score y evalúa visualmente 5 fotogramas candidatos.
                </div>
              </div>

              <label className="flex items-center gap-2 font-mono text-xs text-zinc-300">
                Cortar silencios ≥
                <input
                  type="number"
                  min={2}
                  max={30}
                  value={minSilenceCutSec}
                  onChange={(e) => setMinSilenceCutSec(Math.max(2, Number(e.target.value) || 5))}
                  className="w-16 rounded border border-zinc-700 bg-[#0B0D10] px-2 py-1 text-center"
                />
                seg
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePlanLongform()}
                disabled={planningLongform}
                className="inline-flex items-center gap-1.5 rounded border border-cyan-500/40 bg-cyan-500/15 px-3.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {planningLongform ? "Analizando fotogramas y capítulos..." : "Generar Plan + 5 Miniaturas"}
              </button>

              {longform && (
                <button
                  type="button"
                  onClick={() => void handleRenderLongform()}
                  disabled={renderingLongform}
                  className="inline-flex items-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/15 px-3.5 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  {renderingLongform ? "Renderizando MP4 NVENC..." : "Renderizar Vídeo Largo (NVENC)"}
                </button>
              )}
            </div>
          </div>

          {longform && (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              {/* Resumen + 5 Miniaturas evaluadas visualmente */}
              <div className="xl:col-span-7 space-y-4">
                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-lg border border-zinc-800 bg-[#11141A] p-3">
                    <div className="font-mono text-[10px] text-zinc-500">DURACIÓN FINAL</div>
                    <div className="mt-1 font-mono text-base font-semibold text-zinc-100">
                      {formatDuration(longform.finalDurationSec)}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      Original: {formatDuration(longform.originalDurationSec)}
                    </div>
                  </div>

                  <div className="rounded-lg border border-zinc-800 bg-[#11141A] p-3">
                    <div className="font-mono text-[10px] text-zinc-500">SILENCIOS / BRB ELIMINADOS</div>
                    <div className="mt-1 font-mono text-base font-semibold text-emerald-400">
                      -{formatDuration(longform.savedSilenceSec)}
                    </div>
                    <div className="text-[11px] text-zinc-500">{longform.keepIntervals.length} bloques activos</div>
                  </div>

                  <div className="rounded-lg border border-zinc-800 bg-[#11141A] p-3">
                    <div className="font-mono text-[10px] text-zinc-500">AUTO-TEASER INICIAL</div>
                    <div className="mt-1 font-mono text-base font-semibold text-amber-300">
                      {longform.teaser
                        ? `${formatDuration(longform.teaser.startSec)} → ${formatDuration(longform.teaser.endSec)}`
                        : "Sin teaser"}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      {longform.teaser ? `Hype ${longform.teaser.hypeScore}/100` : "VOD muy corto"}
                    </div>
                  </div>
                </div>

                {/* Galería de 5 miniaturas candidatas */}
                <div className="rounded-lg border border-zinc-800 bg-[#11141A] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                      <ImageIcon className="h-4 w-4 text-amber-400" />
                      5 Fotogramas Candidatos a Miniatura (clic para elegir ganadora)
                    </div>
                    {longform.suggestedOverlayText && (
                      <span className="rounded bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 font-mono text-[11px] text-amber-200">
                        Texto sugerido: &ldquo;{longform.suggestedOverlayText}&rdquo;
                      </span>
                    )}
                  </div>

                  {longform.thumbnails.length === 0 ? (
                    <p className="text-xs text-zinc-500">No se pudieron extraer fotogramas de vídeo para este VOD.</p>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {longform.thumbnails.map((th) => {
                        const isWinner = th.index === longform.selectedThumbnailIdx;
                        return (
                          <button
                            key={th.index}
                            type="button"
                            onClick={() => void handleSelectThumbnail(th.index)}
                            className={`group overflow-hidden rounded-lg border text-left transition ${
                              isWinner
                                ? "border-amber-400 ring-1 ring-amber-400/50 bg-amber-500/10"
                                : "border-zinc-800 bg-[#0B0D10] hover:border-zinc-600"
                            }`}
                          >
                            <div className="relative aspect-video w-full bg-black">
                              {selectedVodId && (
                                <img
                                  src={api.getLongformThumbnailUrl(selectedVodId, th.index, longform.updatedAt)}
                                  alt={`Miniatura ${th.index + 1}`}
                                  className="h-full w-full object-cover"
                                />
                              )}
                              <span className="absolute left-2 top-2 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                                #{th.index + 1} · {th.score}/100
                              </span>
                              {isWinner && (
                                <span className="absolute right-2 top-2 rounded bg-amber-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-black">
                                  SELECCIONADA
                                </span>
                              )}
                            </div>
                            <div className="p-2 text-[11px] text-zinc-400 line-clamp-2">
                              t={formatDuration(th.atSec)} · {th.reason}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Timestamps de Capítulos + Reproductor Longform */}
              <div className="xl:col-span-5 space-y-4">
                <div className="rounded-lg border border-zinc-800 bg-[#11141A] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-100">
                      Capítulos de YouTube ({longform.chapters.length})
                    </span>
                    <button
                      type="button"
                      onClick={copyChaptersToClipboard}
                      className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                    >
                      <ClipboardCopy className="h-3 w-3" /> Copiar para YouTube
                    </button>
                  </div>

                  <pre className="max-h-48 overflow-y-auto rounded border border-zinc-800 bg-[#0B0D10] p-3 font-mono text-xs text-cyan-200">
                    {longform.chapters.map((c) => `${formatDuration(c.atSec)} ${c.title}`).join("\n")}
                  </pre>

                  {/* Aprobar y Programar Capítulo Largo en YouTube Data API v3 */}
                  <div className="space-y-2 border-t border-zinc-800/80 pt-3">
                    <div className="text-xs font-semibold text-emerald-300">
                      Aprobar y Programar en YouTube (con capítulos + miniatura ganadora)
                    </div>
                    <input
                      type="text"
                      value={longformTitle}
                      onChange={(e) => setLongformTitle(e.target.value)}
                      placeholder="Título del vídeo largo en YouTube"
                      className="w-full rounded border border-zinc-800 bg-[#0B0D10] px-2.5 py-1.5 text-xs text-zinc-100"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={longformPrivacy}
                        onChange={(e) =>
                          setLongformPrivacy(e.target.value as "private" | "unlisted" | "scheduled")
                        }
                        className="rounded border border-zinc-800 bg-[#0B0D10] px-2.5 py-1.5 text-xs text-amber-200"
                      >
                        <option value="private">Privado</option>
                        <option value="unlisted">Oculto</option>
                        <option value="scheduled">Programado (publishAt)</option>
                      </select>
                      {longformPrivacy === "scheduled" && (
                        <input
                          type="datetime-local"
                          value={scheduledLocalDt}
                          onChange={(e) => setScheduledLocalDt(e.target.value)}
                          className="rounded border border-amber-500/40 bg-[#0B0D10] px-2 py-1 font-mono text-xs text-amber-200"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => void handleApproveLongform()}
                        className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Enviar al Scheduler
                      </button>
                    </div>
                  </div>
                </div>

                {longform.renderPath && selectedVodId && (
                  <div className="rounded-lg border border-emerald-500/40 bg-[#11141A] p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-emerald-300">
                        Master 16:9 Renderizado ({longform.encoderUsed})
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400 truncate max-w-[220px]">
                        {longform.renderPath}
                      </span>
                    </div>
                    <video
                      controls
                      src={api.getLongformStreamUrl(selectedVodId, longform.updatedAt)}
                      className="aspect-video w-full rounded bg-black"
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
