import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Country, JobKind, Modality, ModalityRegions } from "./text.ts";

export type Job = {
  id: string;
  /**
   * El portal donde se publicó: computrabajo, laborum, bumeran, multitrabajos, konzerta, trabajando, getonboard, bne,
   * chiletrabajos, empleospublicos, magneto, o la clave de un portal que nos da su feed (FEEDS en sources/feed.ts).
   */
  source: string;
  source_id: string;
  country: Country;
  url: string;
  title: string;
  company: string | null;
  location: string | null;
  region: string | null;
  modality: Modality | null;
  job_type: string | null;
  salary: number | null;
  description: string;
  published_at: string | null;
  first_seen_at: string;
  /** Las palabras del lugar sin la región (ingest.ts, localityOf), separadas por espacio. */
  locality?: string | null;
  /** Lo que la extracción leyó en el aviso, en JSON (facts.ts, JobFacts). null si no se extrajo. */
  facts?: string | null;
};

export type User = {
  phone: string;
  country: Country;
  name: string | null;
  summary: string;
  /** Qué estudió o estudia, si lo dijo. */
  studies: string | null;
  /** true si busca su primer trabajo; null si no lo ha dicho. */
  first_job: boolean | null;
  /** Tipos de trabajo que acepta; vacío si le da lo mismo. */
  job_kinds: JobKind[];
  roles: string[];
  regions: string[];
  modalities: Modality[];
  /** Una modalidad que solo le sirve en algunas de sus regiones: { presencial: ["maule"] }. */
  modality_regions: ModalityRegions;
  /** Comunas o ciudades donde puede ir a trabajar, si las nombró; vacío: cualquier lugar de sus regiones. Las mira el juez. */
  localities: string[];
  min_salary: number | null;
  exclude: string[];
  active: boolean;
  matched_until: string;
  /** Cuándo se buscó a pedido por última vez (al guardar el perfil o con buscar_avisos). */
  searched_at: string | null;
  last_notified_at: string | null;
  /** El id en Vatio del último mensaje automático, para saber si la persona le respondió. */
  last_message_id: number | null;
  /** Mensajes automáticos seguidos a los que no respondió, contando el último. */
  unanswered: number;
  /**
   * Por qué no está activa: no respondía, lo pidió, se dio de baja en WhatsApp o su país está cerrado (la lista de
   * espera, ver `syncCountries`). null si está activa.
   */
  paused_reason: PauseReason | null;
  paused_at: string | null;
};

export type PauseReason = "sin_respuesta" | "pedido" | "baja" | "pais";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  country TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  company TEXT,
  location TEXT,
  region TEXT,
  modality TEXT,
  job_type TEXT,
  salary INTEGER,
  description TEXT NOT NULL,
  published_at TEXT,
  first_seen_at TEXT NOT NULL,
  embedding BLOB,
  -- Huella del aviso (ver dedupeKey). Si otro aviso con la misma huella llegó antes,
  -- duplicate_of apunta a ese y este no se ofrece a nadie.
  dedupe_key TEXT,
  locality TEXT,
  duplicate_of TEXT,
  facts TEXT,
  -- Cuándo se le preguntó al portal si seguía publicado (ver liveness.ts). NULL: nunca, desde que llegó.
  checked_at TEXT,
  -- Lo que respondió esa vez: 1 publicado, 0 cerrado, NULL no se supo (la página cambió o el portal falló).
  checked_open INTEGER
);
CREATE INDEX IF NOT EXISTS jobs_dedupe ON jobs(dedupe_key);
CREATE INDEX IF NOT EXISTS jobs_country_seen ON jobs(country, first_seen_at);

CREATE TABLE IF NOT EXISTS users (
  phone TEXT PRIMARY KEY,
  country TEXT NOT NULL,
  name TEXT,
  summary TEXT NOT NULL,
  studies TEXT,
  first_job INTEGER,
  job_kinds TEXT NOT NULL DEFAULT '[]',
  roles TEXT NOT NULL DEFAULT '[]',
  regions TEXT NOT NULL DEFAULT '[]',
  modalities TEXT NOT NULL DEFAULT '[]',
  modality_regions TEXT NOT NULL DEFAULT '{}',
  localities TEXT NOT NULL DEFAULT '[]',
  min_salary INTEGER,
  exclude TEXT NOT NULL DEFAULT '[]',
  embedding BLOB,
  role_embeddings BLOB,
  active INTEGER NOT NULL DEFAULT 1,
  matched_until TEXT NOT NULL,
  searched_at TEXT,
  last_notified_at TEXT,
  last_message_id INTEGER,
  unanswered INTEGER NOT NULL DEFAULT 0,
  paused_reason TEXT,
  paused_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Un aviso evaluado para un usuario: pending (por mandar), sent, rejected (el modelo lo descartó) o skipped (no
-- llegó al juez: no estaba entre los más parecidos de esa persona, ver judgeCutoff).
CREATE TABLE IF NOT EXISTS deliveries (
  phone TEXT NOT NULL,
  job_id TEXT NOT NULL,
  score REAL,
  reason TEXT,
  status TEXT NOT NULL,
  useful INTEGER,
  feedback TEXT,
  applied INTEGER,
  token TEXT,
  clicks INTEGER NOT NULL DEFAULT 0,
  first_click_at TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  -- Cuándo apareció en el historial de la app. Mientras no, ahí es nuevo y lo cuenta el maletín.
  viewed_at TEXT,
  -- El modelo que juzgó el aviso, para comparar modelos con usuarios reales. NULL: antes del 30-11-2026, Claude Haiku 5.5.
  model TEXT,
  PRIMARY KEY (phone, job_id)
);
CREATE INDEX IF NOT EXISTS deliveries_status ON deliveries(status);

-- Registro forense de cada llamada a la API (menos /health y la landing). El teléfono va como hash.
CREATE TABLE IF NOT EXISTS api_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  caller TEXT NOT NULL,
  ip TEXT,
  phone_id TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS api_log_at ON api_log(at);
-- Que nadie, ni el propio backend, edite el registro: solo se agregan filas o se borran las vencidas.
CREATE TRIGGER IF NOT EXISTS api_log_no_update BEFORE UPDATE ON api_log
BEGIN SELECT RAISE(ABORT, 'api_log es de solo agregar'); END;

-- Lo que hace cada persona que conviene contar: cada pausa y reanudación, con el motivo de la pausa (cuántos se pausan
-- por no responder y cuántos vuelven), cuando empieza en la app, cuando comparte Chamba y cuando le pide que postule
-- por ella. Se borran con sus datos.
CREATE TABLE IF NOT EXISTS user_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS user_events_at ON user_events(at);

-- Los códigos para entrar con el número, de antes de entrar con el link de Chamba.
DROP TABLE IF EXISTS login_codes;

-- Una sesión de la app por dispositivo, con el token como hash, y adónde mandarle notificaciones push.
CREATE TABLE IF NOT EXISTS app_sessions (
  token_hash TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  created_at TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  push_token TEXT,
  platform TEXT
);
CREATE INDEX IF NOT EXISTS app_sessions_phone ON app_sessions(phone);

-- Los links de un solo uso para entrar a la app que Chamba manda por WhatsApp (links.ts), con el token como hash.
CREATE TABLE IF NOT EXISTS app_links (
  token_hash TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS app_links_phone ON app_links(phone);

-- Una fila por corrida horaria, con lo que trajo cada fuente, el match y los envíos.
CREATE TABLE IF NOT EXISTS ingest_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  result TEXT,
  error TEXT
);
`;

export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Columnas agregadas después de la primera versión: se crean en bases que ya existían. */
const ADDED_COLUMNS: Array<[table: string, column: string, type: string]> = [
  ["jobs", "dedupe_key", "TEXT"],
  ["jobs", "locality", "TEXT"],
  ["jobs", "duplicate_of", "TEXT"],
  ["users", "studies", "TEXT"],
  ["users", "first_job", "INTEGER"],
  ["users", "job_kinds", "TEXT NOT NULL DEFAULT '[]'"],
  ["users", "last_notified_at", "TEXT"],
  ["users", "searched_at", "TEXT"],
  ["users", "modality_regions", "TEXT NOT NULL DEFAULT '{}'"],
  ["users", "last_message_id", "INTEGER"],
  // Un vector por cargo, uno detrás de otro. NULL: todavía no se calculan (los completa la corrida).
  ["users", "role_embeddings", "BLOB"],
  ["users", "unanswered", "INTEGER NOT NULL DEFAULT 0"],
  ["users", "paused_reason", "TEXT"],
  // Cuántas veces Chamba lo invitó a bajar la app (APP_INVITES) y cuándo fue la última.
  ["users", "app_invites", "INTEGER NOT NULL DEFAULT 0"],
  ["users", "app_invited_at", "TEXT"],
  ["users", "paused_at", "TEXT"],
  ["users", "localities", "TEXT NOT NULL DEFAULT '[]'"],
  ["jobs", "facts", "TEXT"],
  ["deliveries", "model", "TEXT"],
  ["deliveries", "applied", "INTEGER"],
  ["deliveries", "token", "TEXT"],
  ["deliveries", "clicks", "INTEGER NOT NULL DEFAULT 0"],
  ["deliveries", "first_click_at", "TEXT"],
  ["deliveries", "viewed_at", "TEXT"],
  ["jobs", "checked_at", "TEXT"],
  ["jobs", "checked_open", "INTEGER"],
];

/** Columnas que ya no se usan: se borran de las bases que las tenían. */
const DROPPED_COLUMNS: Array<[table: string, column: string]> = [
  // Las frecuencias (apenas, diaria, semanal) y su hora, y la plantilla cada 24 h: hoy es un mensaje al día para todos.
  ["users", "frequency"],
  ["users", "notify_hour"],
  ["users", "last_template_at"],
];

function migrate(db: DatabaseSync): void {
  const has = (table: string, column: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
  // Lo que se entregó antes de que el historial marcara los nuevos ya no es nuevo.
  const viewed = has("deliveries", "viewed_at");
  for (const [table, column, type] of ADDED_COLUMNS) {
    if (!has(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  if (!viewed) db.exec("UPDATE deliveries SET viewed_at = sent_at WHERE status = 'sent'");
  for (const [table, column] of DROPPED_COLUMNS) {
    if (has(table, column)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS deliveries_token ON deliveries(token)");
}

export const now = () => new Date().toISOString();

export function toBlob(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}

export function fromBlob(b: Uint8Array): Float32Array {
  // Copia: el buffer que entrega SQLite puede no estar alineado a 4 bytes.
  return new Float32Array(b.slice().buffer);
}

/** Varios vectores de la misma dimensión en un solo blob, uno detrás de otro. */
export function toBlobs(vs: Float32Array[]): Uint8Array {
  const all = new Float32Array(vs.reduce((n, v) => n + v.length, 0));
  vs.forEach((v, i) => all.set(v, i * (vs[0]?.length ?? 0)));
  return toBlob(all);
}

export function fromBlobs(b: Uint8Array, dim: number): Float32Array[] {
  const all = fromBlob(b);
  return Array.from({ length: Math.floor(all.length / dim) }, (_, i) => all.slice(i * dim, (i + 1) * dim));
}

type Row = Record<string, unknown>;

export function rowToUser(r: Row): User {
  return {
    phone: r.phone as string,
    country: r.country as Country,
    name: (r.name as string | null) ?? null,
    summary: r.summary as string,
    studies: (r.studies as string | null) ?? null,
    first_job: r.first_job === null || r.first_job === undefined ? null : r.first_job === 1,
    job_kinds: JSON.parse(r.job_kinds as string),
    roles: JSON.parse(r.roles as string),
    regions: JSON.parse(r.regions as string),
    modalities: JSON.parse(r.modalities as string),
    modality_regions: JSON.parse((r.modality_regions as string | null) ?? "{}"),
    localities: JSON.parse((r.localities as string | null) ?? "[]"),
    min_salary: (r.min_salary as number | null) ?? null,
    exclude: JSON.parse(r.exclude as string),
    active: r.active === 1,
    matched_until: r.matched_until as string,
    searched_at: (r.searched_at as string | null) ?? null,
    last_notified_at: (r.last_notified_at as string | null) ?? null,
    last_message_id: (r.last_message_id as number | null) ?? null,
    unanswered: (r.unanswered as number | null) ?? 0,
    paused_reason: (r.paused_reason as PauseReason | null) ?? null,
    paused_at: (r.paused_at as string | null) ?? null,
  };
}

/**
 * Un aviso que se cerró deja de ofrecerse: sin vector no entra a ninguna búsqueda, y sale de los pendientes de
 * todos. Los que ya lo recibieron conservan su link.
 */
export function closeJob(db: DatabaseSync, id: string): void {
  db.prepare("UPDATE jobs SET embedding = NULL WHERE id = ?").run(id);
  db.prepare("DELETE FROM deliveries WHERE job_id = ? AND status = 'pending'").run(id);
}

/** Pausa los avisos automáticos de una persona, con el motivo, y lo anota si cambió algo. */
export function pauseUser(db: DatabaseSync, phone: string, reason: PauseReason, at = now()): void {
  const prev = db.prepare("SELECT active, paused_reason FROM users WHERE phone = ?").get(phone) as Row | undefined;
  if (!prev || (prev.active === 0 && prev.paused_reason === reason)) return;
  db.prepare("UPDATE users SET active = 0, paused_reason = ?, paused_at = ?, updated_at = ? WHERE phone = ?").run(reason, at, at, phone);
  db.prepare("INSERT INTO user_events (phone, at, kind, reason) VALUES (?, ?, 'pausa', ?)").run(phone, at, reason);
}

/**
 * Reanuda los avisos de quien estaba en pausa: busca desde ahora (lo acumulado durante la pausa no se manda de golpe) y
 * la cuenta de mensajes sin respuesta parte de cero. La reanudación se anota con el motivo de la pausa. false si ya
 * estaba activa.
 */
export function resumeUser(db: DatabaseSync, phone: string, at = now()): boolean {
  const prev = db.prepare("SELECT active, paused_reason FROM users WHERE phone = ?").get(phone) as Row | undefined;
  if (!prev || prev.active === 1) return false;
  db.prepare(
    "UPDATE users SET active = 1, paused_reason = NULL, paused_at = NULL, unanswered = 0, matched_until = ?, updated_at = ? WHERE phone = ?",
  ).run(at, at, phone);
  db.prepare("INSERT INTO user_events (phone, at, kind, reason) VALUES (?, ?, 'reanuda', ?)").run(phone, at, prev.paused_reason ?? null);
  return true;
}

export function getUser(db: DatabaseSync, phone: string): User | null {
  const r = db.prepare("SELECT * FROM users WHERE phone = ?").get(phone) as Row | undefined;
  return r ? rowToUser(r) : null;
}
