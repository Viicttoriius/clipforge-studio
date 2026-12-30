/** CLI: `pnpm --filter @clipforge/api db:migrate` — aplica migraciones pendientes y muestra el estado. */
import { loadConfig } from "../config.js";
import { openDatabase } from "./index.js";

const config = loadConfig();
const { db, appliedMigrations } = openDatabase(config.dbPath);
const rows = db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all();
console.log(`BD: ${config.dbPath}`);
console.log(appliedMigrations.length ? `Aplicadas ahora: ${appliedMigrations.join(", ")}` : "Sin migraciones pendientes.");
console.table(rows);
db.close();
