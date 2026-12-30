import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "better-sqlite3";
import { nowIso } from "../db/repositories/util.js";

const KEY_BYTES = 32; // AES-256
const IV_BYTES = 12; // GCM nonce estándar 96-bit

/**
 * Bóveda local cifrada con AES-256-GCM autenticado.
 * - La clave maestra vive en `<dataDir>/.vault.key` con permisos restringidos (separada de `clipforge.sqlite`).
 * - SQLite (`secret_vault`) almacena únicamente `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`.
 * - Jamás se guardan tokens OAuth (`access_token` / `refresh_token`) ni `client_secret` en texto plano en SQLite.
 */
export class SecretVault {
  private readonly masterKey: Buffer;

  constructor(
    private readonly db: Database,
    dataDir: string,
  ) {
    const keyPath = join(dataDir, ".vault.key");
    if (existsSync(keyPath)) {
      const raw = Buffer.from(readFileSync(keyPath, "utf8").trim(), "base64");
      if (raw.byteLength !== KEY_BYTES) {
        throw new Error(`Clave de bóveda corrupta en ${keyPath}`);
      }
      this.masterKey = raw;
    } else {
      const generated = randomBytes(KEY_BYTES);
      writeFileSync(keyPath, generated.toString("base64"), { encoding: "utf8", mode: 0o600 });
      try {
        chmodSync(keyPath, 0o600);
      } catch {
        // Windows usa ACLs heredadas del perfil %APPDATA% del usuario
      }
      this.masterKey = generated;
    }
  }

  setJson(secretId: string, payload: unknown): void {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.masterKey, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    const blob = `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;

    this.db
      .prepare(
        `INSERT INTO secret_vault (secret_id, cipher_blob, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(secret_id) DO UPDATE SET cipher_blob = excluded.cipher_blob, updated_at = excluded.updated_at`,
      )
      .run(secretId, blob, nowIso());
  }

  getJson<T>(secretId: string): T | null {
    const row = this.db
      .prepare("SELECT cipher_blob FROM secret_vault WHERE secret_id = ?")
      .get(secretId) as { cipher_blob: string } | undefined;
    if (!row) return null;

    const parts = row.cipher_blob.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") {
      throw new Error(`Formato de secreto no reconocido para ${secretId}`);
    }
    const iv = Buffer.from(parts[1]!, "base64");
    const tag = Buffer.from(parts[2]!, "base64");
    const ciphertext = Buffer.from(parts[3]!, "base64");

    const decipher = createDecipheriv("aes-256-gcm", this.masterKey, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString("utf8")) as T;
  }

  delete(secretId: string): void {
    this.db.prepare("DELETE FROM secret_vault WHERE secret_id = ?").run(secretId);
  }

  has(secretId: string): boolean {
    const r = this.db.prepare("SELECT 1 FROM secret_vault WHERE secret_id = ?").get(secretId);
    return Boolean(r);
  }
}
