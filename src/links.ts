import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";

/**
 * Los links para entrar a la app sin escribir el número: Chamba los manda por WhatsApp (herramienta link_app) y la app
 * los canjea por una sesión (POST /app/canjear). Que el link haya llegado a ese WhatsApp prueba que la persona es dueña
 * del número, como el código de antes, pero sin la plantilla de autenticación que cobra Meta ni teclear nada.
 * Sirven una vez y por una semana; se guarda el hash, no el token.
 */
export const LINK_DAYS = 7;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function newAppLink(db: DatabaseSync, phone: string, at = Date.now()): { link: string; vence: string } {
  const token = randomBytes(18).toString("base64url");
  const vence = new Date(at + LINK_DAYS * 86_400_000).toISOString();
  // Los vencidos hace un mes ya no explican nada.
  db.prepare("DELETE FROM app_links WHERE expires_at < ?").run(new Date(at - 30 * 86_400_000).toISOString());
  db.prepare("INSERT INTO app_links (token_hash, phone, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
    hash(token),
    phone,
    new Date(at).toISOString(),
    vence,
  );
  return { link: `${config.app.linkBase}/a/${token}`, vence };
}

/** El número dueño del link si todavía sirve, y lo deja usado; null si no existe, venció o ya se usó. */
export function redeemAppLink(db: DatabaseSync, token: string, at = Date.now()): string | null {
  const row = db.prepare("SELECT phone, expires_at, used_at FROM app_links WHERE token_hash = ?").get(hash(token)) as
    | { phone: string; expires_at: string; used_at: string | null }
    | undefined;
  if (!row || row.used_at || Date.parse(row.expires_at) <= at) return null;
  const used = db.prepare("UPDATE app_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL").run(new Date(at).toISOString(), hash(token));
  return used.changes === 1 ? row.phone : null;
}
