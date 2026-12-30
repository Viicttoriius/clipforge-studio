import type { ChatMessage, HypeHeatPoint, HypeWeights } from "@clipforge/shared";
import type { HypeWindowInsert } from "../db/repositories/hype.js";
import type { TranscriptSegmentInsert } from "../db/repositories/transcripts.js";

/**
 * Expresiones de reacción/hype frecuentes en streaming (ES + EN) para ponderar la señal léxica ASR.
 */
const HYPE_KEYWORDS: readonly { pattern: RegExp; label: string; weight: number }[] = [
  { pattern: /\b(clip(?:\s*it|azo|ear)?|clipea(?:lo|dlo)?)\b/i, label: "clip", weight: 1.0 },
  { pattern: /\b(qu[eé]\s+locura|no\s+puede\s+ser|no\s+me\s+lo\s+creo|incre[ií]ble|brutal|hist[oó]rico)\b/i, label: "reacción", weight: 0.9 },
  { pattern: /\b(clutch|ace|pentakill|headshot|1v[345]|one\s*tap)\b/i, label: "jugada", weight: 0.95 },
  { pattern: /\b(vamos+|dios+\s*m[ií]o|madre\s+m[ií]a|ostia|hostia|wtf|omg|insane|holy)\b/i, label: "exclamación", weight: 0.75 },
  { pattern: /\b(jaja(?:ja)+|haha(?:ha)+|muerto|ganamos|victoria)\b/i, label: "emoción", weight: 0.65 },
];

const CHAT_HYPE_TOKEN_RE =
  /\b(KEKW|LULW?|OMEGALUL|POG(?:GERS|CHAMP)?|CLIP|WTF|OMG|GOAT|CLUTCH|EZ|GG|F+|W+|JAJA(?:JA)+|HAHA(?:HA)+|XD+)\b|[!?]{3,}/i;

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return sorted[idx] ?? 0;
}

export interface HypeScorerInput {
  vodId: string;
  durationSec: number;
  /** Energía RMS normalizada 0..1 por bucket de `bucketSec` (típicamente 1s). */
  rmsNorm: readonly number[];
  bucketSec: number;
  segments: readonly TranscriptSegmentInsert[];
  chatMessages: readonly ChatMessage[];
  weights: HypeWeights;
  /** Ancho de cada bloque candidato (por defecto 24s). */
  windowSec?: number;
  /** Paso de la ventana deslizante (por defecto 4s). */
  stepSec?: number;
  /** Umbral 0..100 para proponer como ventana candidata. */
  minScore?: number;
  /** Máximo de bloques candidatos tras Non-Maximum Suppression. */
  maxWindows?: number;
}

export interface HypeScorerOutput {
  heatmap: HypeHeatPoint[];
  windows: HypeWindowInsert[];
}

/**
 * Motor Multiseñal Local (Hype Score):
 * Combina velocidad de chat + densidad de emotes/reacciones + picos RMS vocales + keywords ASR,
 * auto-ajustando los pesos cuando el VOD no tiene chat (grabación OBS pura) para mantener escala 0..100.
 */
export function computeHypeScore(input: HypeScorerInput): HypeScorerOutput {
  const bucketSec = input.bucketSec > 0 ? input.bucketSec : 1;
  const totalSec = Math.max(
    input.durationSec,
    input.rmsNorm.length * bucketSec,
    input.segments.reduce((m, s) => Math.max(m, s.endSec), 0),
    input.chatMessages.reduce((m, c) => Math.max(m, c.t), 0),
  );

  if (totalSec <= 0) {
    return { heatmap: [], windows: [] };
  }

  const nBins = Math.max(1, Math.ceil(totalSec / bucketSec));
  const chatCounts = new Float64Array(nBins);
  const emoteCounts = new Float64Array(nBins);
  const keywordScores = new Float64Array(nBins);
  const keywordLabelsPerBin: Set<string>[] = Array.from({ length: nBins }, () => new Set<string>());

  // 1) Binning de mensajes de chat y emotes/reacciones
  for (const msg of input.chatMessages) {
    const bin = Math.min(nBins - 1, Math.max(0, Math.floor(msg.t / bucketSec)));
    chatCounts[bin] = (chatCounts[bin] ?? 0) + 1;
    if (msg.emotes.length > 0 || CHAT_HYPE_TOKEN_RE.test(msg.text)) {
      emoteCounts[bin] = (emoteCounts[bin] ?? 0) + Math.min(3, Math.max(1, msg.emotes.length));
    }
  }

  const hasChat = input.chatMessages.length >= 5;
  const nonZeroChat = [...chatCounts].filter((c) => c > 0);
  const chatRef = Math.max(2, percentile(nonZeroChat, 95));
  const nonZeroEmotes = [...emoteCounts].filter((c) => c > 0);
  const emoteRef = Math.max(1.5, percentile(nonZeroEmotes, 95));

  // 2) Binning de keywords y signos de exclamación en la transcripción ASR
  for (const seg of input.segments) {
    let segWeight = 0;
    const matched: string[] = [];
    for (const kw of HYPE_KEYWORDS) {
      if (kw.pattern.test(seg.text)) {
        segWeight += kw.weight;
        matched.push(kw.label);
      }
    }
    if (seg.text.includes("!")) segWeight += 0.25;
    if (segWeight <= 0) continue;

    const bStart = Math.min(nBins - 1, Math.max(0, Math.floor(seg.startSec / bucketSec)));
    const bEnd = Math.min(nBins - 1, Math.max(bStart, Math.floor(seg.endSec / bucketSec)));
    const capped = Math.min(1, segWeight);
    for (let b = bStart; b <= bEnd; b++) {
      keywordScores[b] = Math.min(1, (keywordScores[b] ?? 0) + capped);
      const set = keywordLabelsPerBin[b];
      if (set) {
        for (const lbl of matched) set.add(lbl);
      }
    }
  }

  // 3) Pesos efectivos: si no hay chat disponible, redistribuimos hacia audioRms + keywords
  let wChat = hasChat ? input.weights.chatVelocity : 0;
  let wEmote = hasChat ? input.weights.emoteDensity : 0;
  let wAudio = input.weights.audioRms;
  let wKw = input.weights.keywords;
  const wSum = wChat + wEmote + wAudio + wKw;
  if (wSum <= 0) {
    wAudio = 0.7;
    wKw = 0.3;
  } else {
    wChat /= wSum;
    wEmote /= wSum;
    wAudio /= wSum;
    wKw /= wSum;
  }

  // 4) Score instantáneo por bin -> curva de mapa de calor (muestreada a máx ~360 puntos para UI fluida)
  const binScore = new Float64Array(nBins);
  for (let i = 0; i < nBins; i++) {
    const cNorm = hasChat ? Math.min(1, (chatCounts[i] ?? 0) / chatRef) : 0;
    const eNorm = hasChat ? Math.min(1, (emoteCounts[i] ?? 0) / emoteRef) : 0;
    const aNorm = Math.min(1, Math.max(0, input.rmsNorm[i] ?? 0));
    const kNorm = Math.min(1, keywordScores[i] ?? 0);
    binScore[i] = Math.round((wChat * cNorm + wEmote * eNorm + wAudio * aNorm + wKw * kNorm) * 1000) / 10;
  }

  const maxHeatPoints = 360;
  const heatStride = Math.max(1, Math.ceil(nBins / maxHeatPoints));
  const heatmap: HypeHeatPoint[] = [];
  for (let i = 0; i < nBins; i += heatStride) {
    let peak = 0;
    for (let j = i; j < Math.min(nBins, i + heatStride); j++) {
      peak = Math.max(peak, binScore[j] ?? 0);
    }
    heatmap.push({
      t: Math.round(i * bucketSec * 10) / 10,
      score: Math.min(100, Math.round(peak * 10) / 10),
    });
  }

  // 5) Ventanas deslizantes + Non-Maximum Suppression (NMS) para obtener los mejores bloques no solapados
  const windowSec = Math.min(Math.max(8, input.windowSec ?? 24), Math.max(8, totalSec));
  const stepSec = Math.max(2, input.stepSec ?? 4);
  const winBins = Math.max(1, Math.round(windowSec / bucketSec));
  const stepBins = Math.max(1, Math.round(stepSec / bucketSec));

  interface RawCandidate {
    startSec: number;
    endSec: number;
    score: number;
    chatVelocity: number;
    emoteDensity: number;
    audioRms: number;
    keywords: number;
    matchedKeywords: string[];
    peakAtSec: number;
  }

  const rawCandidates: RawCandidate[] = [];
  for (let startBin = 0; startBin < nBins; startBin += stepBins) {
    const endBin = Math.min(nBins, startBin + winBins);
    const len = endBin - startBin;
    if (len <= 0) continue;

    let sumChat = 0;
    let sumEmote = 0;
    let sumAudio = 0;
    let maxAudio = 0;
    let maxKw = 0;
    let peakVal = -1;
    let peakBin = startBin;
    const kwSet = new Set<string>();

    for (let b = startBin; b < endBin; b++) {
      sumChat += hasChat ? Math.min(1, (chatCounts[b] ?? 0) / chatRef) : 0;
      sumEmote += hasChat ? Math.min(1, (emoteCounts[b] ?? 0) / emoteRef) : 0;
      const a = Math.min(1, Math.max(0, input.rmsNorm[b] ?? 0));
      sumAudio += a;
      if (a > maxAudio) maxAudio = a;
      const kw = keywordScores[b] ?? 0;
      if (kw > maxKw) maxKw = kw;
      const bs = binScore[b] ?? 0;
      if (bs > peakVal) {
        peakVal = bs;
        peakBin = b;
      }
      const labels = keywordLabelsPerBin[b];
      if (labels) for (const l of labels) kwSet.add(l);
    }

    // Mezcla media + pico dentro de la ventana para capturar explosiones breves de 3-5s en un clip de 24s
    const cSig = Math.min(1, (sumChat / len) * 1.25);
    const eSig = Math.min(1, (sumEmote / len) * 1.25);
    const aSig = Math.min(1, 0.55 * (sumAudio / len) + 0.45 * maxAudio);
    const kSig = Math.min(1, maxKw);

    const score = Math.min(100, Math.round((wChat * cSig + wEmote * eSig + wAudio * aSig + wKw * kSig) * 1000) / 10);
    const startSec = Math.round(startBin * bucketSec * 100) / 100;
    const endSec = Math.round(Math.min(totalSec, endBin * bucketSec) * 100) / 100;
    if (endSec <= startSec) continue;

    rawCandidates.push({
      startSec,
      endSec,
      score,
      chatVelocity: Math.round(cSig * 1000) / 1000,
      emoteDensity: Math.round(eSig * 1000) / 1000,
      audioRms: Math.round(aSig * 1000) / 1000,
      keywords: Math.round(kSig * 1000) / 1000,
      matchedKeywords: [...kwSet],
      peakAtSec: Math.round(peakBin * bucketSec * 100) / 100,
    });
  }

  rawCandidates.sort((a, b) => b.score - a.score);

  const minScore = input.minScore ?? 42;
  const maxWindows = input.maxWindows ?? 10;
  const selected: RawCandidate[] = [];

  for (const cand of rawCandidates) {
    // Garantizamos al menos 1 ventana (el pico absoluto del directo) incluso si el stream fue tranquilo
    if (cand.score < minScore && selected.length > 0) break;

    const overlaps = selected.some((sel) => {
      const inter = Math.min(sel.endSec, cand.endSec) - Math.max(sel.startSec, cand.startSec);
      return inter > windowSec * 0.25;
    });
    if (overlaps) continue;

    selected.push(cand);
    if (selected.length >= maxWindows) break;
  }

  const windows: HypeWindowInsert[] = selected.map((c) => ({
    vodId: input.vodId,
    startSec: c.startSec,
    endSec: c.endSec,
    score: c.score,
    vodDurationSec: totalSec,
    signals: {
      chatVelocity: c.chatVelocity,
      emoteDensity: c.emoteDensity,
      audioRms: c.audioRms,
      keywords: c.keywords,
      matchedKeywords: c.matchedKeywords,
      peakAtSec: c.peakAtSec,
    },
  }));

  return { heatmap, windows };
}
