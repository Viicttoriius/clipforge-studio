import type { ClipCandidate, HypeWindow, VodTimeline } from "@clipforge/shared";
import { formatDuration } from "../lib/format.js";

interface Props {
  timeline: VodTimeline;
  hypeWindows: readonly HypeWindow[];
  selectedClip: ClipCandidate | null;
  currentTimeSec: number;
  onSeek: (sec: number) => void;
}

function heatColor(score: number): string {
  if (score >= 75) return "#f43f5e"; // rose-500 (explosión hype)
  if (score >= 52) return "#f59e0b"; // amber-500
  if (score >= 28) return "#06b6d4"; // cyan-500
  return "#272e3b"; // base NLE
}

export function HypeTimeline({ timeline, hypeWindows, selectedClip, currentTimeSec, onSeek }: Props) {
  const duration = Math.max(1, timeline.durationSec);
  const width = 1000;
  const height = 116;
  const waveCenterY = 54;
  const waveMaxHalf = 36;

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  const playheadX = Math.min(width, Math.max(0, (currentTimeSec / duration) * width));
  const wf = timeline.waveform;
  const heat = timeline.heatmap;

  return (
    <div className="rounded-lg border border-zinc-800/90 bg-[#0C0F14] p-3 space-y-2 select-none">
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-zinc-400">
        <div className="flex items-center gap-3">
          <span className="text-cyan-300 font-semibold">{formatDuration(currentTimeSec)}</span>
          <span className="text-zinc-600">/</span>
          <span>{formatDuration(duration)}</span>
          {selectedClip && (
            <span className="rounded bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] text-amber-200">
              IN {formatDuration(selectedClip.startSec)} · OUT {formatDuration(selectedClip.endSec)} (
              {(selectedClip.endSec - selectedClip.startSec).toFixed(1)}s)
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 text-[10px]">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-rose-500" /> Hype ≥75
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-amber-500" /> Hype 52-74
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-cyan-500" /> Audio Waveform
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-zinc-700" /> Silencio/BRB ({timeline.silences.length})
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        onClick={handleClick}
        className="h-28 w-full cursor-pointer rounded border border-zinc-800/80 bg-[#080A0D]"
      >
        {/* 1) Intervalos de silencio / pantallas BRB */}
        {timeline.silences.map((sil, i) => {
          const x = (sil.startSec / duration) * width;
          const w = Math.max(1, ((sil.endSec - sil.startSec) / duration) * width);
          return <rect key={`sil-${i}`} x={x} y={0} width={w} height={height} fill="#181c24" opacity={0.55} />;
        })}

        {/* 2) Ventanas Hype candidatas (fondo sutil) */}
        {hypeWindows.map((hw) => {
          const x = (hw.startSec / duration) * width;
          const w = Math.max(2, ((hw.endSec - hw.startSec) / duration) * width);
          return <rect key={hw.id} x={x} y={0} width={w} height={92} fill="#f43f5e" opacity={0.11} />;
        })}

        {/* 3) Waveform simétrica de audio */}
        {wf.map((amp, idx) => {
          const x = (idx / Math.max(1, wf.length)) * width;
          const barW = Math.max(1, width / Math.max(1, wf.length) - 0.3);
          const h = Math.max(1.5, amp * waveMaxHalf);
          return (
            <rect
              key={`wf-${idx}`}
              x={x}
              y={waveCenterY - h}
              width={barW}
              height={h * 2}
              fill="#22d3ee"
              opacity={0.62}
            />
          );
        })}

        {/* 4) Carril inferior de Mapa de Calor del Hype Score (y = 94..116) */}
        <line x1={0} y1={93} x2={width} y2={93} stroke="#1e2430" strokeWidth={1} />
        {heat.map((pt, idx) => {
          const nextT = heat[idx + 1]?.t ?? duration;
          const x = (pt.t / duration) * width;
          const w = Math.max(2, ((nextT - pt.t) / duration) * width);
          const barH = Math.max(3, (pt.score / 100) * 20);
          return (
            <rect
              key={`hm-${idx}`}
              x={x}
              y={115 - barH}
              width={w}
              height={barH}
              fill={heatColor(pt.score)}
              opacity={0.92}
            />
          );
        })}

        {/* 5) Región IN..OUT del ClipCandidate seleccionado */}
        {selectedClip && (
          <g>
            <rect
              x={(selectedClip.startSec / duration) * width}
              y={1}
              width={Math.max(3, ((selectedClip.endSec - selectedClip.startSec) / duration) * width)}
              height={height - 2}
              fill="#fbbf24"
              opacity={0.16}
              stroke="#fbbf24"
              strokeWidth={1.6}
            />
          </g>
        )}

        {/* 6) Cabezal de reproducción (Playhead) */}
        <line x1={playheadX} y1={0} x2={playheadX} y2={height} stroke="#ffffff" strokeWidth={1.8} />
        <polygon points={`${playheadX - 5},0 ${playheadX + 5},0 ${playheadX},7`} fill="#ffffff" />
      </svg>
    </div>
  );
}
