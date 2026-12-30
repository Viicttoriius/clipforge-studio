import {
  SceneTemplateCreateSchema,
  SceneTemplateSchema,
  SceneTemplateUpdateSchema,
  type SceneTemplate,
  type SceneTemplateCreate,
  type SceneTemplateUpdate,
} from "@clipforge/shared";
import type { Database } from "better-sqlite3";
import { fromBool, newId, nowIso, parseJson, toBool, toJson } from "./util.js";

interface TemplateRow {
  id: string;
  name: string;
  game: string | null;
  is_default: number;
  layout_json: string;
  created_at: string;
  updated_at: string;
}

const mapTemplate = (r: TemplateRow): SceneTemplate =>
  SceneTemplateSchema.parse({
    id: r.id,
    name: r.name,
    game: r.game,
    isDefault: toBool(r.is_default),
    layout: parseJson(r.layout_json, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });

export class SceneTemplateRepository {
  constructor(private readonly db: Database) {}

  list(): SceneTemplate[] {
    const rows = this.db
      .prepare("SELECT * FROM scene_templates ORDER BY is_default DESC, COALESCE(game, '') ASC, name ASC")
      .all() as TemplateRow[];
    return rows.map(mapTemplate);
  }

  getById(id: string): SceneTemplate | null {
    const r = this.db.prepare("SELECT * FROM scene_templates WHERE id = ?").get(id) as TemplateRow | undefined;
    return r ? mapTemplate(r) : null;
  }

  resolveForGame(game: string | null): SceneTemplate | null {
    if (game) {
      const byGame = this.db
        .prepare("SELECT * FROM scene_templates WHERE LOWER(game) = LOWER(?) ORDER BY is_default DESC LIMIT 1")
        .get(game) as TemplateRow | undefined;
      if (byGame) return mapTemplate(byGame);
    }
    const fallback = this.db
      .prepare("SELECT * FROM scene_templates WHERE game IS NULL ORDER BY is_default DESC LIMIT 1")
      .get() as TemplateRow | undefined;
    return fallback ? mapTemplate(fallback) : null;
  }

  create(input: SceneTemplateCreate): SceneTemplate {
    const parsed = SceneTemplateCreateSchema.parse(input);
    const id = newId();
    const ts = nowIso();
    let row!: TemplateRow;
    this.db.transaction(() => {
      if (parsed.isDefault) {
        this.db
          .prepare("UPDATE scene_templates SET is_default = 0 WHERE COALESCE(game, '') = COALESCE(?, '')")
          .run(parsed.game);
      }
      row = this.db
        .prepare(
          `INSERT INTO scene_templates (id, name, game, is_default, layout_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(id, parsed.name, parsed.game, fromBool(parsed.isDefault), toJson(parsed.layout), ts, ts) as TemplateRow;
    })();
    return mapTemplate(row);
  }

  update(id: string, patch: SceneTemplateUpdate): SceneTemplate | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const p = SceneTemplateUpdateSchema.parse(patch);
    const nextGame = p.game !== undefined ? p.game : existing.game;
    const nextDefault = p.isDefault !== undefined ? p.isDefault : existing.isDefault;
    const nextName = p.name ?? existing.name;
    const nextLayout = p.layout ?? existing.layout;
    const ts = nowIso();

    let row!: TemplateRow;
    this.db.transaction(() => {
      if (nextDefault) {
        this.db
          .prepare("UPDATE scene_templates SET is_default = 0 WHERE COALESCE(game, '') = COALESCE(?, '') AND id <> ?")
          .run(nextGame, id);
      }
      row = this.db
        .prepare(
          `UPDATE scene_templates SET
            name = ?, game = ?, is_default = ?, layout_json = ?, updated_at = ?
           WHERE id = ? RETURNING *`,
        )
        .get(nextName, nextGame, fromBool(nextDefault), toJson(nextLayout), ts, id) as TemplateRow;
    })();
    return mapTemplate(row);
  }

  delete(id: string): boolean {
    return this.db.prepare("DELETE FROM scene_templates WHERE id = ?").run(id).changes > 0;
  }
}
