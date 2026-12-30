import { AI_TASK_OUTPUT_SCHEMAS, type AIRequestParsed } from "@clipforge/shared";
import { z } from "zod";
import type { BuiltPrompt } from "./types.js";

export function buildPromptForRequest(req: AIRequestParsed, retryFeedback?: string): BuiltPrompt {
  const schema = AI_TASK_OUTPUT_SCHEMAS[req.task];
  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;

  const systemPrompt = [
    "Eres el motor de inteligencia editorial de ClipForge Studio, especializado en directos de gaming/IRL (Twitch, Kick, OBS).",
    `Idioma de salida para textos generados (títulos, descripciones, capítulos): "${req.language}".`,
    "REGLA ESTRICTA: Responde ÚNICAMENTE con un objeto JSON válido que cumpla exactamente el JSON Schema adjunto.",
    "No incluyas bloques markdown (```), comentarios ni explicaciones fuera del JSON.",
    `JSON Schema obligatorio:\n${JSON.stringify(jsonSchema)}`,
  ].join("\n");

  let framePaths: string[] = [];
  let taskBody: string;

  switch (req.task) {
    case "moment_detection":
      taskBody = [
        `Analiza las ventanas candidatas de Hype Score del directo "${req.input.vodTitle}" (juego: ${req.input.game ?? "General"}).`,
        "Para cada ventana decide si merece convertirse en clip (short/highlight/teaser), ajusta startSec y endSec al gancho narrativo exacto dentro de [contextStartSec, contextEndSec] y redacta un título atractivo sin clickbait falso.",
        `Ventanas candidatas:\n${JSON.stringify(req.input.windows)}`,
      ].join("\n\n");
      break;

    case "chapter_structuring":
      taskBody = [
        `Estructura capítulos para YouTube del VOD "${req.input.vodTitle}" (juego: ${req.input.game ?? "General"}, duración: ${req.input.durationSec}s).`,
        "El primer capítulo debe empezar en atSec=0. Sugiere teaserSuggestionSec con el segundo más explosivo para abrir el vídeo.",
        ` Esquema temporal de transcripción:\n${JSON.stringify(req.input.outline)}`,
      ].join("\n\n");
      break;

    case "metadata_generation":
      taskBody = [
        `Genera título principal, títulos alternativos, descripción SEO y hashtags para publicar un ${req.input.clipKind} del canal "${req.input.channel}" (juego: ${req.input.game ?? "General"}) en: ${req.input.targets.join(", ")}.`,
        `Transcripción del clip:\n${req.input.transcript}`,
      ].join("\n\n");
      break;

    case "visual_frame_analysis":
      framePaths = req.input.framePaths;
      taskBody = [
        "Analiza visualmente cada fotograma adjunto en orden (index 0..N-1).",
        "Detecta si es una pantalla BRB/pausa/carga, si hay cámara facial visible y puntúa el nivel de acción/emoción visual (0-100).",
        req.input.question ? `Pregunta específica: ${req.input.question}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      break;

    case "thumbnail_selection":
      framePaths = req.input.framePaths;
      taskBody = [
        `Elige la mejor miniatura para YouTube del VOD "${req.input.vodTitle}" (juego: ${req.input.game ?? "General"}) entre los fotogramas adjuntos (index 0..${req.input.framePaths.length - 1}).`,
        "Prioriza expresividad facial, nitidez (sin motion blur excesivo), composición limpia y alto contraste. Sugiere un texto corto opcional (máx 4 palabras) para sobreimprimir.",
      ].join("\n");
      break;

    case "silent_clip_analysis":
      framePaths = req.input.framePaths;
      taskBody = [
        `Este segmento [${req.input.startSec}s - ${req.input.endSec}s] tuvo alto Hype en el chat pero poca voz.`,
        "Examina los fotogramas adjuntos, explica qué ocurre visualmente, puntúa si vale como clip y sugiere un título.",
      ].join("\n");
      break;

    case "subtitle_cleanup":
      taskBody = [
        "Limpia errores fonéticos típicos de ASR (nombres de juegos, jerga de streaming, puntuación) manteniendo los mismos índices `idx` y sin alterar el significado ni añadir palabras inventadas.",
        `Líneas:\n${JSON.stringify(req.input.lines)}`,
      ].join("\n\n");
      break;
  }

  const userPrompt = retryFeedback
    ? `${taskBody}\n\n[CORRECCIÓN OBLIGATORIA DEL INTENTO ANTERIOR]\nTu respuesta anterior falló la validación Zod:\n${retryFeedback}\nDevuelve SOLO el JSON corregido cumpliendo estrictamente el esquema.`
    : taskBody;

  return {
    task: req.task,
    systemPrompt,
    userPrompt,
    jsonSchema,
    framePaths,
  };
}
