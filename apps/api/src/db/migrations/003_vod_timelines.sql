-- ClipForge Studio · migración 003 · timeline consolidado por VOD (waveform + heatmap Hype + silencios BRB)

CREATE TABLE vod_timelines (
  vod_id         TEXT PRIMARY KEY REFERENCES vods (id) ON DELETE CASCADE,
  duration_sec   REAL NOT NULL CHECK (duration_sec >= 0),
  waveform_json  TEXT NOT NULL DEFAULT '[]',
  heatmap_json   TEXT NOT NULL DEFAULT '[]',
  silences_json  TEXT NOT NULL DEFAULT '[]',
  chat_count     INTEGER NOT NULL DEFAULT 0,
  segment_count  INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL
);
