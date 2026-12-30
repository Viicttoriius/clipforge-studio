-- ClipForge Studio · migración 001 · esquema inicial
-- Convenciones: ids TEXT (UUID), fechas TEXT ISO-8601 UTC, JSON en columnas *_json.

CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value_json  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE vods (
  id             TEXT PRIMARY KEY,
  platform       TEXT NOT NULL CHECK (platform IN ('twitch', 'kick', 'local')),
  external_id    TEXT NOT NULL,
  channel        TEXT NOT NULL,
  title          TEXT NOT NULL DEFAULT '',
  game           TEXT,
  duration_sec   REAL CHECK (duration_sec IS NULL OR duration_sec >= 0),
  recorded_at    TEXT,
  thumbnail_url  TEXT,
  vod_url        TEXT,
  local_path     TEXT,
  status         TEXT NOT NULL DEFAULT 'discovered',
  error          TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (platform, external_id)
);
CREATE INDEX idx_vods_recorded_at ON vods (recorded_at DESC);
CREATE INDEX idx_vods_status ON vods (status);

CREATE TABLE vod_assets (
  id          TEXT PRIMARY KEY,
  vod_id      TEXT NOT NULL REFERENCES vods (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  path        TEXT NOT NULL,
  size_bytes  INTEGER,
  meta_json   TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_vod_assets_vod ON vod_assets (vod_id, kind);

CREATE TABLE transcript_segments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  vod_id      TEXT NOT NULL REFERENCES vods (id) ON DELETE CASCADE,
  start_sec   REAL NOT NULL,
  end_sec     REAL NOT NULL,
  text        TEXT NOT NULL,
  words_json  TEXT NOT NULL DEFAULT '[]',
  speaker     TEXT,
  CHECK (end_sec >= start_sec)
);
CREATE INDEX idx_transcript_vod_time ON transcript_segments (vod_id, start_sec);

CREATE TABLE hype_windows (
  id                 TEXT PRIMARY KEY,
  vod_id             TEXT NOT NULL REFERENCES vods (id) ON DELETE CASCADE,
  start_sec          REAL NOT NULL,
  end_sec            REAL NOT NULL,
  score              REAL NOT NULL CHECK (score BETWEEN 0 AND 100),
  signals_json       TEXT NOT NULL,
  context_start_sec  REAL NOT NULL,
  context_end_sec    REAL NOT NULL,
  sent_to_ai         INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL,
  CHECK (end_sec > start_sec)
);
CREATE INDEX idx_hype_vod_score ON hype_windows (vod_id, score DESC);

CREATE TABLE scene_templates (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  game         TEXT,
  is_default   INTEGER NOT NULL DEFAULT 0,
  layout_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
-- Solo una plantilla por defecto por juego (NULL = genérica)
CREATE UNIQUE INDEX idx_templates_default_per_game ON scene_templates (COALESCE(game, '')) WHERE is_default = 1;

CREATE TABLE clip_candidates (
  id                 TEXT PRIMARY KEY,
  vod_id             TEXT NOT NULL REFERENCES vods (id) ON DELETE CASCADE,
  hype_window_id     TEXT REFERENCES hype_windows (id) ON DELETE SET NULL,
  template_id        TEXT REFERENCES scene_templates (id) ON DELETE SET NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('short', 'chapter', 'teaser', 'highlight')),
  start_sec          REAL NOT NULL,
  end_sec            REAL NOT NULL,
  title              TEXT NOT NULL DEFAULT '',
  description        TEXT NOT NULL DEFAULT '',
  hashtags_json      TEXT NOT NULL DEFAULT '[]',
  ai_score           REAL,
  ai_provider        TEXT,
  ai_rationale       TEXT,
  subtitle_ass_path  TEXT,
  render_path        TEXT,
  status             TEXT NOT NULL DEFAULT 'candidate',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  CHECK (end_sec > start_sec)
);
CREATE INDEX idx_clips_vod ON clip_candidates (vod_id, start_sec);
CREATE INDEX idx_clips_status ON clip_candidates (status);

CREATE TABLE publish_jobs (
  id             TEXT PRIMARY KEY,
  clip_id        TEXT NOT NULL REFERENCES clip_candidates (id) ON DELETE CASCADE,
  target         TEXT NOT NULL CHECK (target IN ('youtube', 'youtube_shorts', 'tiktok', 'instagram_reels')),
  privacy        TEXT NOT NULL CHECK (privacy IN ('private', 'unlisted', 'scheduled', 'public')),
  scheduled_at   TEXT,
  status         TEXT NOT NULL DEFAULT 'draft',
  metadata_json  TEXT NOT NULL,
  external_id    TEXT,
  external_url   TEXT,
  attempts       INTEGER NOT NULL DEFAULT 0,
  error          TEXT,
  approved_at    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  -- Regla de negocio a nivel de BD: nada público sin aprobación humana
  CHECK (privacy <> 'public' OR approved_at IS NOT NULL),
  CHECK (privacy <> 'scheduled' OR scheduled_at IS NOT NULL)
);
CREATE INDEX idx_publish_status_time ON publish_jobs (status, scheduled_at);

CREATE TABLE jobs (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,
  vod_id       TEXT REFERENCES vods (id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'queued',
  progress     REAL NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 1),
  message      TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json  TEXT,
  error        TEXT,
  created_at   TEXT NOT NULL,
  started_at   TEXT,
  finished_at  TEXT
);
CREATE INDEX idx_jobs_status ON jobs (status, created_at DESC);

CREATE TABLE ai_usage_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id     TEXT NOT NULL,
  task           TEXT NOT NULL,
  provider       TEXT NOT NULL CHECK (provider IN ('copilot', 'antigravity', 'ollama')),
  model          TEXT,
  attempt        INTEGER NOT NULL,
  success        INTEGER NOT NULL,
  error_kind     TEXT,
  error          TEXT,
  latency_ms     INTEGER NOT NULL,
  input_tokens   INTEGER,
  output_tokens  INTEGER,
  vod_id         TEXT REFERENCES vods (id) ON DELETE SET NULL,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_ai_usage_provider_time ON ai_usage_logs (provider, created_at DESC);
CREATE INDEX idx_ai_usage_request ON ai_usage_logs (request_id);

-- Conexiones a plataformas de publicación/ingesta. Los tokens OAuth NO se guardan aquí en claro:
-- TODO(phase-4): almacenar refresh tokens cifrados con Electron safeStorage y guardar solo la referencia.
CREATE TABLE platform_connections (
  platform      TEXT PRIMARY KEY CHECK (platform IN ('youtube', 'tiktok', 'instagram', 'twitch', 'kick')),
  account_name  TEXT,
  status        TEXT NOT NULL DEFAULT 'disconnected',
  scopes_json   TEXT NOT NULL DEFAULT '[]',
  token_ref     TEXT,
  meta_json     TEXT NOT NULL DEFAULT '{}',
  updated_at    TEXT NOT NULL
);

CREATE TABLE health_snapshots (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  overall      TEXT NOT NULL,
  report_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
