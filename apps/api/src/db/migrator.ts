import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Database } from "better-sqlite3";

export interface MigrationFile {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
  applied_at: string;
}

const MIGRATION_RE = /^(\d{3,})_([a-z0-9_]+)\.sql$/i;

function resolveMigrationsDir(): string {
  if (process.env.CLIPFORGE_MIGRATIONS_DIR && existsSync(process.env.CLIPFORGE_MIGRATIONS_DIR)) {
    return process.env.CLIPFORGE_MIGRATIONS_DIR;
  }
  const local = join(dirname(fileURLToPath(import.meta.url)), "migrations");
  return local;
}

export const MIGRATIONS_DIR = resolveMigrationsDir();

export function loadMigrationFiles(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  const files = readdirSync(dir)
    .map((f) => ({ f, m: MIGRATION_RE.exec(f) }))
    .filter((x): x is { f: string; m: RegExpExecArray } => x.m !== null)
    .map(({ f, m }) => {
      const sql = readFileSync(join(dir, f), "utf8");
      return {
        version: Number(m[1]),
        name: m[2] ?? f,
        sql,
        checksum: createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex"),
      };
    })
    .sort((a, b) => a.version - b.version);

  const seen = new Set<number>();
  for (const mig of files) {
    if (seen.has(mig.version)) throw new Error(`Migración duplicada con versión ${mig.version}`);
    seen.add(mig.version);
  }
  return files;
}

/**
 * Aplica migraciones pendientes en orden, cada una en su propia transacción.
 * Si una migración ya aplicada cambió de contenido (checksum), aborta: las migraciones son inmutables.
 */
export function runMigrations(db: Database, files: MigrationFile[] = loadMigrationFiles()): { applied: number[] } {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    checksum   TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);

  const applied = new Map(
    (db.prepare("SELECT version, name, checksum, applied_at FROM schema_migrations").all() as AppliedMigration[]).map((r) => [
      r.version,
      r,
    ]),
  );

  for (const mig of files) {
    const prev = applied.get(mig.version);
    if (prev && prev.checksum !== mig.checksum) {
      throw new Error(
        `La migración ${mig.version}_${mig.name} fue modificada tras aplicarse (checksum distinto). Crea una migración nueva en lugar de editarla.`,
      );
    }
  }

  const insert = db.prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)");
  const newlyApplied: number[] = [];
  for (const mig of files) {
    if (applied.has(mig.version)) continue;
    db.transaction(() => {
      db.exec(mig.sql);
      insert.run(mig.version, mig.name, mig.checksum, new Date().toISOString());
    })();
    newlyApplied.push(mig.version);
  }
  return { applied: newlyApplied };
}
