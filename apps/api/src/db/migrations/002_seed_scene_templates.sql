-- ClipForge Studio · migración 002 · plantillas de escena 9:16 por defecto
-- Coordenadas normalizadas 0..1. Origen asumido 16:9 (1920x1080); destino 1080x1920.

INSERT INTO scene_templates (id, name, game, is_default, layout_json, created_at, updated_at)
VALUES (
  'tpl_facecam_top',
  'Facecam arriba + gameplay',
  NULL,
  1,
  json('{
    "canvas": {"width": 1080, "height": 1920},
    "backgroundBlur": true,
    "layers": [
      {"id": "cam", "kind": "camera", "source": {"x": 0.75, "y": 0.0, "w": 0.25, "h": 0.25}, "target": {"x": 0.0, "y": 0.0, "w": 1.0, "h": 0.3333}, "zIndex": 2, "enabled": true, "borderRadius": 0},
      {"id": "game", "kind": "gameplay", "source": {"x": 0.263, "y": 0.0, "w": 0.474, "h": 1.0}, "target": {"x": 0.0, "y": 0.3333, "w": 1.0, "h": 0.6667}, "zIndex": 1, "enabled": true, "borderRadius": 0},
      {"id": "subs", "kind": "subtitles", "source": null, "target": {"x": 0.05, "y": 0.62, "w": 0.9, "h": 0.15}, "zIndex": 10, "enabled": true, "borderRadius": 0}
    ],
    "subtitles": {"fontFamily": "Montserrat ExtraBold", "fontSize": 84, "primaryColor": "#FFFFFF", "highlightColor": "#FFD60A", "outlineColor": "#000000", "outlineWidth": 6, "wordsPerLine": 3, "uppercase": true, "verticalPosition": 0.72}
  }'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);

INSERT INTO scene_templates (id, name, game, is_default, layout_json, created_at, updated_at)
VALUES (
  'tpl_gameplay_full',
  'Gameplay completo (sin cámara)',
  NULL,
  0,
  json('{
    "canvas": {"width": 1080, "height": 1920},
    "backgroundBlur": true,
    "layers": [
      {"id": "game", "kind": "gameplay", "source": {"x": 0.2187, "y": 0.0, "w": 0.5625, "h": 1.0}, "target": {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}, "zIndex": 1, "enabled": true, "borderRadius": 0},
      {"id": "subs", "kind": "subtitles", "source": null, "target": {"x": 0.05, "y": 0.68, "w": 0.9, "h": 0.15}, "zIndex": 10, "enabled": true, "borderRadius": 0}
    ],
    "subtitles": {"fontFamily": "Montserrat ExtraBold", "fontSize": 80, "primaryColor": "#FFFFFF", "highlightColor": "#00E5FF", "outlineColor": "#000000", "outlineWidth": 6, "wordsPerLine": 3, "uppercase": true, "verticalPosition": 0.75}
  }'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);
