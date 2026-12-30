<p align="center">
  <img src="apps/desktop/src/renderer/public/logo.png" width="112" alt="ClipForge Studio Logo" />
</p>

<h1 align="center">ClipForge Studio</h1>

<p align="center">
  <strong>Estudio de escritorio Local-First con IA Híbrida para convertir directos de Twitch, Kick y grabaciones OBS en Shorts virales (9:16) y Capítulos Largos para YouTube (16:9).</strong>
</p>

<p align="center">
  <img src="apps/desktop/src/renderer/public/hero-banner.png" width="100%" alt="ClipForge Studio Banner" />
</p>

---

## Características Principales

- **Local-First y Cero Coste Extra en Nube:** Transcripción palabra por palabra (`faster-whisper` CUDA / CPU), análisis DSP de energía vocal (`SciPy` + `NumPy`), recorte selectivo y renderizado acelerado por GPU NVIDIA (`h264_nvenc` con fallback automático a `libx264`).
- **Ingesta Inteligente en 2 Fases:**
  - **Fase 1:** Descarga o extrae únicamente la pista de audio ligera (`16 kHz` mono + preview AAC) y el historial de chat `.jsonl` sin bajar VODs completos de 20 GB.
  - **Fase 2:** Recorta o descarga exclusivamente los segundos de los clips aprobados (`yt-dlp --download-sections` + `FFmpeg`).
- **Motor Multiseñal (Hype Score):** Combina velocidad de chat, densidad de emotes/risas, picos vocales RMS y palabras clave ASR con *Non-Maximum Suppression*, enviando a la IA únicamente los bloques candidatos con contexto `±45s`.
- **`AIProviderRouter` Híbrido con Validación Zod:**
  1. **GitHub Copilot SDK (`@microsoft/copilot-sdk` v2):** Login Device-Code integrado reutilizando tu suscripción OAuth local para momentos, capítulos y SEO.
  2. **Google Antigravity CLI (`agy` headless JSON):** Control preventivo de cuota (`agy usage --json`) y análisis visual multimodal de fotogramas y miniaturas.
  3. **Ollama Local:** Tienda integrada en la app para encender y descargar modelos gratuitos (`qwen3:8b`, `qwen2.5vl:7b`, `qwen3:4b`) directamente en tu GPU.
- **Verticales 9:16 + Subtítulos Karaoke `.ass`:** Editor visual de plantillas por juego (cámara + gameplay + HUD + chat) y quemado palabra por palabra con sonoridad normalizada a `-14 LUFS`.
- **Capítulos Largos 16:9 para YouTube:** Eliminación automática de silencios/pantallas BRB, auto-teaser inicial con el mayor pico Hype, capítulos remapeados y extracción/evaluación visual de 5 miniaturas candidatas.
- **Publicación Segura y Bóveda AES-256-GCM:** Nada se publica en público sin aprobación humana previa (`private`, `unlisted` o `scheduled`). Integración con **YouTube Data API v3** (Resumable Upload 8 MB + `publishAt` + `thumbnails.set`) y conectores listos para **TikTok Content Posting API v2** e **Instagram Graph API Reels**.

---

## Estructura del Monorepo (`pnpm workspaces`)

```text
clipforge-studio/
├── apps/
│   ├── desktop/            # Electron + React 19 + Vite 8 + Tailwind CSS v4 + electron-builder (.exe NSIS)
│   └── api/                # Fastify + better-sqlite3 (WAL + migraciones SQL + AES-256-GCM Vault) + WebSockets
├── services/
│   └── media-worker/       # Python 3.12 + FastAPI + faster-whisper + SciPy/NumPy + PyAV + FFmpeg + yt-dlp
└── packages/
    └── shared/             # Contratos TypeScript estrictos y esquemas Zod v4 compartidos
```

---

## Desarrollo y Construcción del Instalador `.exe`

```bash
# 1. Instalar dependencias del monorepo
pnpm install

# 2. Arrancar en modo desarrollo (API :4317 + Media Worker :4318 + Electron Desktop :5173)
pnpm dev

# 3. Verificación estática de tipos y suite de tests de integración (Fases 1-5)
pnpm typecheck
pnpm test

# 4. Generar el instalador autónomo de Windows (apps/desktop/release/ClipForge-Studio-Setup-0.5.0.exe + .sha256)
pnpm dist:win
```

---

## Auto-Actualización en 1 Clic (GitHub Releases)

ClipForge Studio incluye `GitHubAutoUpdater` integrado en Electron:
1. Comprueba periódicamente `https://api.github.com/repos/Viicttoriius/clipforge-studio/releases/latest`.
2. Si detecta una versión superior a la instalada, **descarga automáticamente el nuevo `.exe` en segundo plano** y verifica su integridad criptográfica `.sha256`.
3. Muestra un aviso superior con el botón **«Reiniciar y actualizar ahora»**, que instala la actualización en modo silencioso (`/VERYSILENT /AUTORELAUNCH=1`) y relanza la aplicación actualizada sin asistentes manuales.
4. Para publicar una nueva versión automáticamente vía GitHub Actions (`.github/workflows/release.yml`), actualiza `version` en `apps/desktop/package.json` y sube un tag:
   ```bash
   git tag v0.5.1 && git push --tags
   ```
