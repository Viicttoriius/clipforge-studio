-- ClipForge Studio · migración 005 · bóveda cifrada AES-256-GCM para credenciales OAuth de publicación

CREATE TABLE secret_vault (
  secret_id    TEXT PRIMARY KEY,
  cipher_blob  TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
