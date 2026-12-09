import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { now, rowToUser } from "./db.ts";
import { stats } from "./feedback.ts";
import { ISO_DATE } from "./match.ts";
import { normalize, regionMatches, regionOf, type Country } from "./text.ts";

/**
 * Consola de admin, con su propia clave (ADMIN_API_KEY), distinta de la que usa Vatio. Lee todo y solo escribe una
 * cosa: las preferencias de una persona (PATCH /admin/users/:id), para corregir lo que el agente guardó mal.
 * Los teléfonos nunca salen completos: se identifican por un hash y se muestran enmascarados.
 */

/** Identificador estable de una persona que no revela su número. */
export function phoneId(phone: string): string {
  return createHmac("sha256", config.backendApiKey || "dev").update(`phone|${phone}`).digest("hex").slice(0, 16);
}

/** "+56948454110" -> "+56 9 •••• 4110". */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return `+${digits.slice(0, 2)} ${digits.slice(2, 3)} •••• ${digits.slice(-4)}`;
}

const DAY = 86_400_000;
const since = (days: number) => new Date(Date.now() - days * DAY).toISOString();
type Row = Record<string, unknown>;

/** Sin tildes y en minúsculas, del mismo largo que el texto en NFC: lo que se encuentra aquí se puede citar de allá. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Una frase de búsqueda como expresión: sus palabras seguidas en ese orden, cada una desde el comienzo de una palabra
 * del texto ("cultur" encuentra "cultural" y "cultura"; "arte" no encuentra "parte"), sin importar tildes ni signos.
 */
function phrase(q: string): RegExp | null {
  const words = normalize(q).split(" ").filter(Boolean);
  return words.length ? new RegExp(`(?<![a-z0-9])${words.join("[^a-z0-9]+")}`) : null;
}

/** El pedazo de la descripción alrededor de lo encontrado. */
function snippet(text: string, at: number, length: number): string {
  const from = Math.max(0, at - 90);
  const to = Math.min(text.length, at + length + 90);
  return `${from > 0 ? "…" : ""}${text.slice(from, to).replace(/\s+/g, " ").trim()}${to < text.length ? "…" : ""}`;
}

export type JobQuery = { q: string[]; country?: Country; region?: string; source?: string; days: number; all: boolean; limit: number };

export function createAdmin(db: DatabaseSync) {
  const all = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...(args as [])) as Row[];
  const one = (sql: string, ...args: unknown[]) => db.prepare(sql).get(...(args as [])) as Row;

  function findUser(id: string) {
    for (const r of all("SELECT * FROM users")) if (phoneId(r.phone as string) === id) return r;
    return null;
  }

  return {
    /** Resumen, embudo y series por día de los últimos `days` días. */
    overview(days: number) {
      const from = since(days);
      const daily = all(
        `SELECT substr(created_at, 1, 10) AS day, COALESCE(SUM(status != 'skipped'), 0) AS evaluated,
                COALESCE(SUM(status = 'skipped'), 0) AS skipped, COALESCE(SUM(status = 'rejected'), 0) AS rejected, COALESCE(SUM(status = 'sent'), 0) AS sent,
                COALESCE(SUM(clicks > 0), 0) AS clicked, COALESCE(SUM(useful = 1), 0) AS useful,
                COALESCE(SUM(applied = 1), 0) AS applied
         FROM deliveries WHERE created_at >= ? GROUP BY 1 ORDER BY 1`,
        from,
      );
      const newUsers = all("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS users FROM users WHERE created_at >= ? GROUP BY 1 ORDER BY 1", from);
      const newJobs = all(
        `SELECT substr(first_seen_at, 1, 10) AS day, COUNT(*) AS jobs, COALESCE(SUM(duplicate_of IS NOT NULL), 0) AS duplicates
         FROM jobs WHERE first_seen_at >= ? GROUP BY 1 ORDER BY 1`,
        from,
      );
      return {
        generated_at: now(),
        ...stats(db, days),
        users_by_country: all("SELECT country, COUNT(*) AS users, COALESCE(SUM(active), 0) AS active FROM users GROUP BY 1 ORDER BY 2 DESC"),
        jobs_by_country: all(
          "SELECT country, COUNT(*) AS jobs, COALESCE(SUM(duplicate_of IS NULL), 0) AS unique_jobs FROM jobs GROUP BY 1 ORDER BY 2 DESC",
        ),
        daily: { deliveries: daily, new_users: newUsers, new_jobs: newJobs },
        engagement: this.engagement(days),
        shares: this.shares(days),
        last_run: this.runs(1)[0] ?? null,
      };
    },

    /**
     * Si la gente responde los mensajes automáticos: quién está activo y quién en pausa (y por qué), cuántos mensajes
     * seguidos lleva sin responder cada activo, y las pausas y reanudaciones de los últimos `days` días.
     */
    engagement(days: number) {
      const from = since(days);
      const count = (sql: string, ...args: unknown[]) => Number(one(sql, ...args).n ?? 0);
      const events = (kind: string, reason: string) =>
        count("SELECT COUNT(*) AS n FROM user_events WHERE kind = ? AND reason IS ? AND at >= ?", kind, reason, from);
      return {
        active: count("SELECT COUNT(*) AS n FROM users WHERE active = 1"),
        // `otro`: pausas de antes de que se anotara el motivo.
        paused: {
          sin_respuesta: count("SELECT COUNT(*) AS n FROM users WHERE active = 0 AND paused_reason = 'sin_respuesta'"),
          pedido: count("SELECT COUNT(*) AS n FROM users WHERE active = 0 AND paused_reason = 'pedido'"),
          baja: count("SELECT COUNT(*) AS n FROM users WHERE active = 0 AND paused_reason = 'baja'"),
          otro: count("SELECT COUNT(*) AS n FROM users WHERE active = 0 AND paused_reason IS NULL"),
        },
        // Activos por mensajes automáticos seguidos sin responder; con `max_unanswered`, el siguiente es el de la pausa.
        max_unanswered: config.maxUnanswered,
        unanswered: all(
          `SELECT MIN(unanswered, ?) AS streak, COUNT(*) AS users FROM users WHERE active = 1 GROUP BY 1 ORDER BY 1`,
          config.maxUnanswered,
        ),
        period: {
          paused_no_reply: events("pausa", "sin_respuesta"),
          resumed_after_no_reply: events("reanuda", "sin_respuesta"),
          paused_requested: events("pausa", "pedido"),
          resumed_after_request: events("reanuda", "pedido"),
          opted_out: events("pausa", "baja"),
        },
        daily: all(
          `SELECT substr(at, 1, 10) AS day, kind, reason, COUNT(*) AS n FROM user_events WHERE at >= ? GROUP BY 1, 2, 3 ORDER BY 1`,
          from,
        ),
      };
    },

    /**
     * Compartir Chamba desde la app en los últimos `days` días: cuántas veces lo tocaron, cuántas la mandaron, cuántas
     * personas y por qué app. Las visitas que trae cada link (utm_source=app, utm_content=su ref) están en Umami.
     */
    shares(days: number) {
      const from = since(days);
      const count = (sql: string) => Number(one(sql, from).n ?? 0);
      return {
        taps: count("SELECT COUNT(*) AS n FROM user_events WHERE kind = 'comparte' AND at >= ?"),
        sent: count("SELECT COUNT(*) AS n FROM user_events WHERE kind = 'comparte' AND reason LIKE 'enviada%' AND at >= ?"),
        people: count("SELECT COUNT(DISTINCT phone) AS n FROM user_events WHERE kind = 'comparte' AND reason LIKE 'enviada%' AND at >= ?"),
        by_app: all(
          `SELECT COALESCE(NULLIF(substr(reason, 9), ''), 'desconocida') AS app, COUNT(*) AS sent FROM user_events
           WHERE kind = 'comparte' AND reason LIKE 'enviada%' AND at >= ? GROUP BY 1 ORDER BY 2 DESC`,
          from,
        ),
      };
    },

    /** Estado de cada fuente: cuántos avisos tiene, cuántos llegaron en 24 h y cómo le fue en la última corrida. */
    sources() {
      const last = this.runs(1)[0]?.ingested as Record<string, Row> | undefined;
      const rows = all(
        `SELECT source, country, COUNT(*) AS jobs, COALESCE(SUM(first_seen_at >= ?), 0) AS last_24h,
                COALESCE(SUM(duplicate_of IS NOT NULL), 0) AS duplicates, MAX(first_seen_at) AS newest
         FROM jobs GROUP BY 1, 2 ORDER BY 3 DESC`,
        since(1),
      );
      return { last_run: last ?? null, by_source: rows };
    },

    /**
     * Avisos que llegaron en los últimos `days` días. Por defecto, los que se pueden ofrecer, con el mismo corte que la
     * búsqueda (sin duplicados ni cerrados, y publicados hace a lo más `days` días); con `all`, también esos, marcados.
     * Cada `q` es una frase que tiene que estar en el título o la descripción (basta una); la región se escribe como
     * la diría la persona ("Valparaíso", "Región V"). Primero los que la tienen en el título, después los más nuevos.
     */
    jobs(opts: JobQuery) {
      const patterns = opts.q.map(phrase).filter((p): p is RegExp => p !== null);
      const region = opts.region ? (regionOf(opts.country ?? "CL", opts.region) ?? normalize(opts.region)) : null;
      const from = since(opts.days);
      const where = ["first_seen_at >= ?"];
      const args: unknown[] = [from];
      if (opts.country) (where.push("country = ?"), args.push(opts.country));
      if (opts.source) (where.push("source LIKE ?"), args.push(`${opts.source}%`));
      if (!opts.all) {
        where.push("duplicate_of IS NULL", "embedding IS NOT NULL", `(published_at IS NULL OR published_at NOT GLOB '${ISO_DATE}' OR published_at >= ?)`);
        args.push(from.slice(0, 10));
      }
      const columns = `id, source, country, title, company, location, region, modality, job_type, salary, published_at,
        first_seen_at, url, duplicate_of, embedding IS NOT NULL AS offerable${patterns.length ? ", description" : ""}`;
      // Fila por fila y sin ORDER BY, para no juntar ni ordenar en memoria las descripciones de todo el período: solo se
      // guarda lo que calza, y eso se ordena después.
      const found: Row[] = [];
      for (const row of db.prepare(`SELECT ${columns} FROM jobs WHERE ${where.join(" AND ")}`).iterate(...(args as [])) as Iterable<Row>) {
        if (region && !(row.region && regionMatches([region], row.region as string))) continue;
        const { description, offerable, duplicate_of, ...job } = row;
        const out: Row = opts.all ? { ...job, offerable: offerable === 1, duplicate_of } : job;
        if (patterns.length) {
          const inTitle = patterns.some((p) => p.test(fold(job.title as string)));
          const text = String(description ?? "").normalize("NFC");
          const body = inTitle ? "" : fold(text);
          const hit = inTitle ? null : (patterns.map((p) => p.exec(body)).find((m) => m !== null) ?? null);
          if (!inTitle && !hit) continue;
          out.matched_in = inTitle ? "title" : "description";
          if (hit) out.snippet = snippet(text, hit.index, hit[0].length);
        }
        found.push(out);
      }
      const rank = (r: Row) => (r.matched_in === "title" ? 1 : 0);
      found.sort((a, b) => rank(b) - rank(a) || String(b.first_seen_at).localeCompare(String(a.first_seen_at)));
      return { total: found.length, region, jobs: found.slice(0, opts.limit) };
    },

    /** Personas, sin su número. */
    users(limit: number) {
      return all(
        `SELECT u.*, (SELECT COUNT(*) FROM deliveries d WHERE d.phone = u.phone AND d.status = 'sent') AS sent,
                (SELECT COUNT(*) FROM deliveries d WHERE d.phone = u.phone AND d.clicks > 0) AS clicked,
                (SELECT COUNT(*) FROM deliveries d WHERE d.phone = u.phone AND d.useful = 1) AS useful,
                (SELECT COUNT(*) FROM deliveries d WHERE d.phone = u.phone AND d.useful = 0) AS not_useful,
                (SELECT MAX(sent_at) FROM deliveries d WHERE d.phone = u.phone) AS last_sent_at
         FROM users u ORDER BY u.created_at DESC LIMIT ?`,
        limit,
      ).map((r) => {
        const u = rowToUser(r);
        return {
          id: phoneId(u.phone), phone: maskPhone(u.phone), country: u.country, summary: u.summary, studies: u.studies,
          first_job: u.first_job, job_kinds: u.job_kinds, roles: u.roles, regions: u.regions, active: u.active,
          paused_reason: u.paused_reason, paused_at: u.paused_at, unanswered: u.unanswered, last_notified_at: u.last_notified_at,
          created_at: r.created_at, updated_at: r.updated_at, sent: r.sent, clicked: r.clicked, useful: r.useful,
          not_useful: r.not_useful, last_sent_at: r.last_sent_at,
        };
      });
    },

    /** El teléfono detrás de un id, para editar su perfil. Nunca sale de la consola. */
    phoneOf(id: string): string | null {
      return (findUser(id)?.phone as string | undefined) ?? null;
    },

    /** Una persona y cada aviso que se evaluó para ella. */
    user(id: string) {
      const r = findUser(id);
      if (!r) return null;
      const u = rowToUser(r);
      const deliveries = all(
        `SELECT d.status, d.score, d.reason, d.clicks, d.useful, d.applied, d.feedback, d.created_at, d.sent_at,
                j.id AS job_id, j.title, j.company, j.location, j.source, j.url
         FROM deliveries d LEFT JOIN jobs j ON j.id = d.job_id WHERE d.phone = ? ORDER BY d.created_at DESC LIMIT 200`,
        u.phone,
      );
      const events = all("SELECT at, kind, reason FROM user_events WHERE phone = ? ORDER BY id DESC LIMIT 50", u.phone);
      const { phone: _p, ...profile } = u;
      return { id, phone: maskPhone(u.phone), profile, created_at: r.created_at, updated_at: r.updated_at, deliveries, events };
    },

    /** Corridas horarias, de la más nueva a la más vieja. */
    runs(limit: number) {
      return all("SELECT * FROM ingest_runs ORDER BY id DESC LIMIT ?", limit).map((r) => ({
        id: r.id, started_at: r.started_at, finished_at: r.finished_at, error: r.error,
        ...(JSON.parse((r.result as string) || "{}") as Row),
      }));
    },

    /** Registro forense de llamadas a la API. */
    log(opts: { limit: number; path?: string; caller?: string; status?: number }) {
      const where: string[] = [];
      const args: unknown[] = [];
      if (opts.path) (where.push("path LIKE ?"), args.push(`${opts.path}%`));
      if (opts.caller) (where.push("caller = ?"), args.push(opts.caller));
      if (opts.status) (where.push("status = ?"), args.push(opts.status));
      return all(
        `SELECT * FROM api_log ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
        ...args,
        opts.limit,
      );
    },

    ping: () => one("SELECT COUNT(*) AS jobs FROM jobs"),
  };
}

/** Registra una llamada. Append-only: la API no tiene forma de editar ni borrar estas filas. */
export function logCall(
  db: DatabaseSync,
  e: { method: string; path: string; status: number; ms: number; caller: string; ip: string | null; phone?: string | null; error?: string | null },
) {
  db.prepare(
    `INSERT INTO api_log (at, method, path, status, ms, caller, ip, phone_id, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(now(), e.method, e.path.slice(0, 200), e.status, Math.round(e.ms), e.caller, e.ip, e.phone ? phoneId(e.phone) : null, e.error?.slice(0, 300) ?? null);
}
