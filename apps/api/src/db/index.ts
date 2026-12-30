import BetterSqlite3 from "better-sqlite3";
import type { Database } from "better-sqlite3";
import { runMigrations } from "./migrator.js";

export type DB = Database;

export function openDatabase(path: string): { db: DB; appliedMigrations: number[] } {
  const db = new BetterSqlite3(path);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  const { applied } = runMigrations(db);
  return { db, appliedMigrations: applied };
}

export { runMigrations } from "./migrator.js";
export * from "./repositories/index.js";
