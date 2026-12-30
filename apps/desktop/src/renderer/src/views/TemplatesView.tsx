import { useCallback, useEffect, useState } from "react";
import type { SceneLayer, SceneTemplate, SceneTemplateLayout } from "@clipforge/shared";
import { CopyPlus, Layers, Plus, Save, Trash2 } from "lucide-react";
import { api } from "../lib/api.js";

const LAYER_COLORS: Record<string, string> = {
  camera: "border-cyan-400 bg-cyan-500/20 text-cyan-200",
  gameplay: "border-indigo-400 bg-indigo-500/20 text-indigo-200",
  subtitles: "border-amber-400 bg-amber-500/20 text-amber-200",
  hud: "border-emerald-400 bg-emerald-500/20 text-emerald-200",
  chat: "border-purple-400 bg-purple-500/20 text-purple-200",
};

export function TemplatesView() {
  const [templates, setTemplates] = useState<SceneTemplate[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [gameDraft, setGameDraft] = useState("");
  const [isDefaultDraft, setIsDefaultDraft] = useState(false);
  const [layoutDraft, setLayoutDraft] = useState<SceneTemplateLayout | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTemplates = useCallback(async (keepId?: string) => {
    try {
      const res = await api.listTemplates();
      setTemplates(res.items);
      const target = res.items.find((t) => t.id === keepId) ?? res.items[0] ?? null;
      if (target) {
        setSelectedId(target.id);
        setNameDraft(target.name);
        setGameDraft(target.game ?? "");
        setIsDefaultDraft(target.isDefault);
        setLayoutDraft(structuredClone(target.layout));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const handleSelect = (tpl: SceneTemplate) => {
    setSelectedId(tpl.id);
    setNameDraft(tpl.name);
    setGameDraft(tpl.game ?? "");
    setIsDefaultDraft(tpl.isDefault);
    setLayoutDraft(structuredClone(tpl.layout));
    setFeedback(null);
    setError(null);
  };

  const updateLayer = (layerId: string, updater: (l: SceneLayer) => SceneLayer) => {
    setLayoutDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        layers: prev.layers.map((l) => (l.id === layerId ? updater(l) : l)),
      };
    });
  };

  const handleAddOptionalLayer = (kind: "hud" | "chat" | "camera") => {
    setLayoutDraft((prev) => {
      if (!prev) return prev;
      const id = `${kind}_${Date.now().toString(36).slice(-4)}`;
      const newLayer: SceneLayer = {
        id,
        kind,
        source:
          kind === "hud"
            ? { x: 0.35, y: 0.85, w: 0.3, h: 0.14 }
            : kind === "chat"
              ? { x: 0.0, y: 0.25, w: 0.2, h: 0.5 }
              : { x: 0.75, y: 0.0, w: 0.25, h: 0.25 },
        target:
          kind === "hud"
            ? { x: 0.15, y: 0.86, w: 0.7, h: 0.1 }
            : kind === "chat"
              ? { x: 0.04, y: 0.36, w: 0.38, h: 0.24 }
              : { x: 0.0, y: 0.0, w: 1.0, h: 0.32 },
        zIndex: 5,
        enabled: true,
        borderRadius: 0,
      };
      return { ...prev, layers: [...prev.layers, newLayer] };
    });
  };

  const handleRemoveLayer = (layerId: string) => {
    setLayoutDraft((prev) => {
      if (!prev || prev.layers.length <= 1) return prev;
      return { ...prev, layers: prev.layers.filter((l) => l.id !== layerId) };
    });
  };

  const handleSaveCurrent = async () => {
    if (!selectedId || !layoutDraft) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const updated = await api.updateTemplate(selectedId, {
        name: nameDraft.trim() || "Plantilla 9:16",
        game: gameDraft.trim() || null,
        isDefault: isDefaultDraft,
        layout: layoutDraft,
      });
      await loadTemplates(updated.id);
      setFeedback(`Plantilla "${updated.name}" actualizada en SQLite.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicateAsNew = async () => {
    if (!layoutDraft) return;
    setSaving(true);
    setError(null);
    try {
      const created = await api.createTemplate({
        name: `${nameDraft.trim() || "Plantilla"} (${gameDraft.trim() || "Copia"})`,
        game: gameDraft.trim() || null,
        isDefault: isDefaultDraft,
        layout: layoutDraft,
      });
      await loadTemplates(created.id);
      setFeedback(`Nueva plantilla "${created.name}" creada.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!selectedId || templates.length <= 1) return;
    try {
      await api.deleteTemplate(selectedId);
      await loadTemplates();
      setFeedback("Plantilla eliminada.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Editor de Plantillas Verticales 9:16 por Juego</h1>
          <p className="mt-1 text-xs text-zinc-400">
            Configura qué regiones 16:9 recortar (cámara, gameplay, HUD, chat) y cómo componerlas en `1080×1920` con quemado karaoke `.ass` palabra por palabra.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDuplicateAsNew()}
            disabled={saving || !layoutDraft}
            className="inline-flex items-center gap-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
          >
            <CopyPlus className="h-3.5 w-3.5" />
            Guardar como Nueva
          </button>
          <button
            type="button"
            onClick={() => void handleSaveCurrent()}
            disabled={saving || !layoutDraft}
            className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            Guardar Cambios
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">{error}</div>
      )}
      {feedback && (
        <div className="rounded border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          {feedback}
        </div>
      )}

      {/* Selector de plantillas guardadas */}
      <div className="flex flex-wrap items-center gap-2">
        {templates.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            onClick={() => handleSelect(tpl)}
            className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition ${
              tpl.id === selectedId
                ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-100"
                : "border-zinc-800 bg-[#11141A] text-zinc-400 hover:border-zinc-700"
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>{tpl.name}</span>
            {tpl.game && <span className="rounded bg-zinc-800 px-1.5 py-0.2 font-mono text-[10px]">{tpl.game}</span>}
            {tpl.isDefault && (
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.2 font-mono text-[9px] text-emerald-300">
                DEFAULT
              </span>
            )}
          </button>
        ))}
      </div>

      {layoutDraft && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Previsualizador Dual: Origen 16:9 -> Destino 9:16 */}
          <div className="xl:col-span-5 rounded-lg border border-zinc-800 bg-[#11141A] p-4 space-y-4">
            <div className="text-xs font-semibold text-zinc-200">1. Regiones de Recorte sobre Frame 16:9 (Origen)</div>
            <div className="relative aspect-video w-full overflow-hidden rounded border border-zinc-700 bg-[#080A0E]">
              {layoutDraft.layers
                .filter((l) => l.enabled && l.source !== null)
                .map((layer) => (
                  <div
                    key={`src-${layer.id}`}
                    style={{
                      left: `${layer.source!.x * 100}%`,
                      top: `${layer.source!.y * 100}%`,
                      width: `${layer.source!.w * 100}%`,
                      height: `${layer.source!.h * 100}%`,
                    }}
                    className={`absolute flex items-center justify-center border-2 font-mono text-[10px] uppercase ${
                      LAYER_COLORS[layer.kind] ?? "border-zinc-400 bg-zinc-700/30"
                    }`}
                  >
                    SRC: {layer.kind}
                  </div>
                ))}
            </div>

            <div className="text-xs font-semibold text-zinc-200">2. Lienzo Final 9:16 (`1080×1920` + Karaoke `.ass`)</div>
            <div className="flex justify-center">
              <div className="relative w-52 aspect-[9/16] overflow-hidden rounded-md border border-zinc-700 bg-[#07090C] shadow-lg">
                {[...layoutDraft.layers]
                  .sort((a, b) => a.zIndex - b.zIndex)
                  .filter((l) => l.enabled && l.kind !== "subtitles")
                  .map((layer) => (
                    <div
                      key={`dst-${layer.id}`}
                      style={{
                        left: `${layer.target.x * 100}%`,
                        top: `${layer.target.y * 100}%`,
                        width: `${layer.target.w * 100}%`,
                        height: `${layer.target.h * 100}%`,
                      }}
                      className={`absolute flex items-center justify-center border font-mono text-[10px] uppercase ${
                        LAYER_COLORS[layer.kind] ?? "border-zinc-500 bg-zinc-800/40"
                      }`}
                    >
                      {layer.kind}
                    </div>
                  ))}

                {/* Simulación en vivo del subtítulo karaoke .ass */}
                <div
                  style={{ top: `${layoutDraft.subtitles.verticalPosition * 100}%` }}
                  className="pointer-events-none absolute inset-x-2 -translate-y-1/2 text-center font-extrabold tracking-tight"
                >
                  <span
                    style={{
                      color: layoutDraft.subtitles.primaryColor,
                      textShadow: `0 2px 6px ${layoutDraft.subtitles.outlineColor}`,
                    }}
                    className="text-xs"
                  >
                    {layoutDraft.subtitles.uppercase ? "QUÉ " : "Qué "}
                  </span>
                  <span
                    style={{
                      color: layoutDraft.subtitles.highlightColor,
                      textShadow: `0 2px 6px ${layoutDraft.subtitles.outlineColor}`,
                    }}
                    className="text-sm"
                  >
                    {layoutDraft.subtitles.uppercase ? "CLUTCH " : "clutch "}
                  </span>
                  <span
                    style={{
                      color: layoutDraft.subtitles.primaryColor,
                      textShadow: `0 2px 6px ${layoutDraft.subtitles.outlineColor}`,
                    }}
                    className="text-xs"
                  >
                    {layoutDraft.subtitles.uppercase ? "BRO!" : "bro!"}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Controles de Plantilla, Capas y Estilo ASS */}
          <div className="xl:col-span-7 space-y-4">
            {/* Metadatos de plantilla */}
            <div className="rounded-lg border border-zinc-800 bg-[#11141A] p-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-[11px] text-zinc-400">Nombre</label>
                  <input
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    className="mt-1 w-full rounded border border-zinc-800 bg-[#0B0D10] px-2.5 py-1.5 text-xs text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400">Juego asociado (vacío = genérica)</label>
                  <input
                    type="text"
                    value={gameDraft}
                    onChange={(e) => setGameDraft(e.target.value)}
                    placeholder="Ej. Valorant, League of Legends"
                    className="mt-1 w-full rounded border border-zinc-800 bg-[#0B0D10] px-2.5 py-1.5 text-xs text-zinc-100"
                  />
                </div>
                <div className="flex flex-col justify-end gap-1.5">
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isDefaultDraft}
                      onChange={(e) => setIsDefaultDraft(e.target.checked)}
                      className="accent-cyan-400"
                    />
                    Default para este juego
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={layoutDraft.backgroundBlur}
                      onChange={(e) =>
                        setLayoutDraft((prev) => (prev ? { ...prev, backgroundBlur: e.target.checked } : prev))
                      }
                      className="accent-cyan-400"
                    />
                    Fondo desenfocado (`boxblur`)
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleAddOptionalLayer("camera")}
                    className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                  >
                    <Plus className="h-3 w-3" /> Añadir Cámara
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddOptionalLayer("hud")}
                    className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                  >
                    <Plus className="h-3 w-3" /> Añadir HUD
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddOptionalLayer("chat")}
                    className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700"
                  >
                    <Plus className="h-3 w-3" /> Añadir Chat
                  </button>
                </div>

                {templates.length > 1 && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteCurrent()}
                    className="inline-flex items-center gap-1 rounded border border-rose-500/30 bg-rose-950/30 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-950/60"
                  >
                    <Trash2 className="h-3 w-3" /> Eliminar plantilla
                  </button>
                )}
              </div>
            </div>

            {/* Editor de capas */}
            <div className="rounded-lg border border-zinc-800 bg-[#11141A] p-4 space-y-3">
              <div className="text-xs font-semibold text-zinc-200">Capas de Composición FFmpeg (`filter_complex`)</div>
              <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                {layoutDraft.layers
                  .filter((l) => l.kind !== "subtitles")
                  .map((layer) => (
                    <div key={layer.id} className="rounded border border-zinc-800 bg-[#0B0D10] p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="inline-flex items-center gap-2 font-mono text-xs uppercase text-cyan-300">
                          <input
                            type="checkbox"
                            checked={layer.enabled}
                            onChange={(e) => updateLayer(layer.id, (l) => ({ ...l, enabled: e.target.checked }))}
                            className="accent-cyan-400"
                          />
                          {layer.kind} ({layer.id}) · z={layer.zIndex}
                        </label>
                        <button
                          type="button"
                          onClick={() => handleRemoveLayer(layer.id)}
                          className="text-[11px] text-zinc-500 hover:text-rose-300"
                        >
                          Quitar
                        </button>
                      </div>

                      {layer.source && (
                        <div className="grid grid-cols-4 gap-2 font-mono text-[10px] text-zinc-400">
                          {(["x", "y", "w", "h"] as const).map((coord) => (
                            <label key={`s-${coord}`}>
                              SRC.{coord.toUpperCase()} ({layer.source![coord].toFixed(2)})
                              <input
                                type="range"
                                min={coord === "w" || coord === "h" ? 0.05 : 0}
                                max={1}
                                step={0.01}
                                value={layer.source![coord]}
                                onChange={(e) =>
                                  updateLayer(layer.id, (l) => ({
                                    ...l,
                                    source: l.source ? { ...l.source, [coord]: Number(e.target.value) } : null,
                                  }))
                                }
                                className="w-full accent-indigo-400"
                              />
                            </label>
                          ))}
                        </div>
                      )}

                      <div className="grid grid-cols-4 gap-2 font-mono text-[10px] text-zinc-400">
                        {(["x", "y", "w", "h"] as const).map((coord) => (
                          <label key={`t-${coord}`}>
                            DST.{coord.toUpperCase()} ({layer.target[coord].toFixed(2)})
                            <input
                              type="range"
                              min={coord === "w" || coord === "h" ? 0.05 : 0}
                              max={1}
                              step={0.01}
                              value={layer.target[coord]}
                              onChange={(e) =>
                                updateLayer(layer.id, (l) => ({
                                  ...l,
                                  target: { ...l.target, [coord]: Number(e.target.value) },
                                }))
                              }
                              className="w-full accent-cyan-400"
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
              </div>
            </div>

            {/* Estilo de subtítulos .ass */}
            <div className="rounded-lg border border-zinc-800 bg-[#11141A] p-4 space-y-3">
              <div className="text-xs font-semibold text-amber-300">
                Estilo de Subtítulos Dinámicos Palabra por Palabra (`.ass`)
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                <div>
                  <label className="block text-[11px] text-zinc-400">Fuente</label>
                  <input
                    type="text"
                    value={layoutDraft.subtitles.fontFamily}
                    onChange={(e) =>
                      setLayoutDraft((prev) =>
                        prev ? { ...prev, subtitles: { ...prev.subtitles, fontFamily: e.target.value } } : prev,
                      )
                    }
                    className="mt-1 w-full rounded border border-zinc-800 bg-[#0B0D10] px-2 py-1 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400">Tamaño ({layoutDraft.subtitles.fontSize}px)</label>
                  <input
                    type="range"
                    min={36}
                    max={130}
                    value={layoutDraft.subtitles.fontSize}
                    onChange={(e) =>
                      setLayoutDraft((prev) =>
                        prev ? { ...prev, subtitles: { ...prev.subtitles, fontSize: Number(e.target.value) } } : prev,
                      )
                    }
                    className="mt-2 w-full accent-amber-400"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400">
                    Palabras/golpe ({layoutDraft.subtitles.wordsPerLine})
                  </label>
                  <input
                    type="range"
                    min={1}
                    max={6}
                    value={layoutDraft.subtitles.wordsPerLine}
                    onChange={(e) =>
                      setLayoutDraft((prev) =>
                        prev
                          ? { ...prev, subtitles: { ...prev.subtitles, wordsPerLine: Number(e.target.value) } }
                          : prev,
                      )
                    }
                    className="mt-2 w-full accent-amber-400"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400">
                    Altura Y ({Math.round(layoutDraft.subtitles.verticalPosition * 100)}%)
                  </label>
                  <input
                    type="range"
                    min={0.15}
                    max={0.9}
                    step={0.01}
                    value={layoutDraft.subtitles.verticalPosition}
                    onChange={(e) =>
                      setLayoutDraft((prev) =>
                        prev
                          ? { ...prev, subtitles: { ...prev.subtitles, verticalPosition: Number(e.target.value) } }
                          : prev,
                      )
                    }
                    className="mt-2 w-full accent-amber-400"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
                <label className="inline-flex items-center gap-1.5 text-zinc-300">
                  Color base
                  <input
                    type="color"
                    value={layoutDraft.subtitles.primaryColor}
                    onChange={(e) =>
                      setLayoutDraft((prev) =>
                        prev ? { ...prev, subtitles: { ...prev.subtitles, primaryColor: e.target.value } } : prev,
                      )
                    }
                    className="h-6 w-8 cursor-pointer bg-transparent"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-zinc-300">
                  Highlight karaoke
                  <input
                    type="color"
                    value={layoutDraft.subtitles.highlightColor}
                    onChange={(e) =>
                      setLayoutDraft((prev) =>
                        prev ? { ...prev, subtitles: { ...prev.subtitles, highlightColor: e.target.value } } : prev,
                      )
                    }
                    className="h-6 w-8 cursor-pointer bg-transparent"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-zinc-300">
                  Contorno
                  <input
                    type="color"
                    value={layoutDraft.subtitles.outlineColor}
                    onChange={(e) =>
                      setLayoutDraft((prev) =>
                        prev ? { ...prev, subtitles: { ...prev.subtitles, outlineColor: e.target.value } } : prev,
                      )
                    }
                    className="h-6 w-8 cursor-pointer bg-transparent"
                  />
                </label>
                <label className="inline-flex items-center gap-2 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={layoutDraft.subtitles.uppercase}
                    onChange={(e) =>
                      setLayoutDraft((prev) =>
                        prev ? { ...prev, subtitles: { ...prev.subtitles, uppercase: e.target.checked } } : prev,
                      )
                    }
                    className="accent-amber-400"
                  />
                  MAYÚSCULAS
                </label>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
