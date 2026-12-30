-- ClipForge Studio · migración 004 · edición de subtítulos en vivo + proyectos de capítulos largos 16:9

ALTER TABLE clip_candidates ADD COLUMN words_override_json TEXT;
ALTER TABLE clip_candidates ADD COLUMN encoder_used TEXT;

CREATE TABLE vod_longform_projects (
  vod_id                  TEXT PRIMARY KEY REFERENCES vods (id) ON DELETE CASCADE,
  teaser_json             TEXT,
  keep_intervals_json     TEXT NOT NULL DEFAULT '[]',
  chapters_json           TEXT NOT NULL DEFAULT '[]',
  thumbnails_json         TEXT NOT NULL DEFAULT '[]',
  selected_thumbnail_idx  INTEGER NOT NULL DEFAULT 0,
  suggested_overlay_text  TEXT,
  original_duration_sec   REAL NOT NULL DEFAULT 0,
  final_duration_sec      REAL NOT NULL DEFAULT 0,
  saved_silence_sec       REAL NOT NULL DEFAULT 0,
  render_path             TEXT,
  encoder_used            TEXT,
  status                  TEXT NOT NULL DEFAULT 'planned',
  error                   TEXT,
  updated_at              TEXT NOT NULL
);
