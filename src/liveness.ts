import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { closeJob } from "./db.ts";
import { operatorOf } from "./ingest.ts";
import { bneOpen } from "./sources/bne.ts";
import { chiletrabajosOpen } from "./sources/chiletrabajos.ts";
import { COMPUTRABAJO_SITES, computrabajoOpen } from "./sources/computrabajo.ts";
import { HttpError, sleep } from "./sources/http.ts";
import { JOBINT_SITES, jobintOpen } from "./sources/jobint.ts";
import { ISO_DATE } from "./match.ts";
import { magnetoOpen } from "./sources/magneto.ts";
import { trabajandoOpen } from "./sources/trabajando.ts";
import { enabledSql, localNow, MAX_AGE_DAYS } from "./text.ts";

/**
 * Si un aviso sigue publicado. Get on Board y Empleos Públicos recorren su listado entero y cierran lo que deja de
 * aparecer (`listed`); los demás portales tienen miles de avisos y solo se recorre lo nuevo, así que un aviso cerrado
 * se seguía ofreciendo hasta que alguien avisaba (`registrar_opinion` con `cerrado`). Aquí se le pregunta a cada
 * portal por los avisos que están por mandarse y, con lo que queda del tope, por los que se ofrecen en las búsquedas.
 */

/** true si sigue publicado, false si se cerró, null si no se sabe (la página cambió o el portal falló). */
export type Check = (job: { source_id: string; url: string }) => Promise<boolean | null>;

/** Cómo se revisa un aviso de cada fuente, por su clave (lo que va antes de ":" en su id). */
export function liveChecks(at = new Date()): Record<string, Check> {
  const checks: Record<string, Check> = {
    trabajando: (j) => trabajandoOpen(j.source_id),
    bne: (j) => bneOpen(j.source_id, localNow("CL", at).date),
    chiletrabajos: (j) => chiletrabajosOpen(j.url),
    magneto: (j) => magnetoOpen(j.url),
  };
  for (const key of Object.keys(COMPUTRABAJO_SITES)) checks[key] = (j) => computrabajoOpen(j.url);
  for (const key of Object.keys(JOBINT_SITES)) checks[key] = (j) => jobintOpen(key, j.source_id);
  return checks;
}

/** Pausa entre dos revisiones del mismo operador: Computrabajo, el más sensible a la carga, va más lento. */
const PAUSE_MS: Record<string, number> = { computrabajo: 1500 };
const DEFAULT_PAUSE_MS = 500;

/** Los pendientes de más puntaje de cada persona que se revisan: los del próximo mensaje y los que siguen. */
export const PENDING_PER_USER = config.maxJobsPerMessage * 3;
/** Un pendiente se vuelve a revisar si pasaron estas horas desde la última vez (o desde que llegó). */
export const PENDING_EVERY_HOURS = 12;
/** Un aviso que se ofrece en las búsquedas se revisa cada estos días, contados desde que llegó. */
export const SWEEP_EVERY_DAYS = 3;

type Due = { id: string; source_id: string; url: string };

export type LivenessReport = Record<string, { checked: number; closed: number; unknown: number; error?: string }>;

const keyOf = (id: string) => id.slice(0, id.indexOf(":"));

/**
 * Los avisos por revisar de un operador, en orden, hasta `limit`:
 * 1. Los que están por mandarse: los `PENDING_PER_USER` pendientes de más puntaje de cada persona activa (el orden de
 *    `pendingJobs`), si no se revisaron en `PENDING_EVERY_HOURS`.
 * 2. Los que se ofrecen en las búsquedas, del que lleva más tiempo sin revisar al que menos, cada `SWEEP_EVERY_DAYS`.
 *    Solo los que una búsqueda todavía puede mostrar, con la regla de `rank`: los publicados hace más de
 *    `MAX_AGE_DAYS` no salen, aunque se guarden hasta `jobRetentionDays`, y eran los primeros de la fila.
 * Llegar del portal cuenta como revisión: lo recién traído estaba publicado.
 */
export function dueJobs(db: DatabaseSync, keys: string[], limit: number, at = new Date()): Due[] {
  if (!keys.length || limit <= 0) return [];
  const mine = keys.map(() => "id LIKE ?").join(" OR ");
  const prefixes = keys.map((k) => `${k}:%`);
  const pendingBefore = new Date(at.getTime() - PENDING_EVERY_HOURS * 3_600_000).toISOString();
  const pending = db
    .prepare(
      `SELECT id, source_id, url FROM jobs JOIN (
         SELECT job_id, MIN(n) AS n FROM (
           SELECT d.job_id, ROW_NUMBER() OVER (PARTITION BY d.phone ORDER BY d.score DESC) AS n
           FROM deliveries d JOIN users u ON u.phone = d.phone
           WHERE d.status = 'pending' AND u.active = 1
         ) WHERE n <= ? GROUP BY job_id
       ) p ON p.job_id = jobs.id
       WHERE embedding IS NOT NULL AND COALESCE(checked_at, first_seen_at) < ? AND (${mine})
       ORDER BY p.n, first_seen_at LIMIT ?`,
    )
    .all(PENDING_PER_USER, pendingBefore, ...prefixes, limit) as Due[];
  if (pending.length >= limit) return pending;
  const sweepBefore = new Date(at.getTime() - SWEEP_EVERY_DAYS * 86_400_000).toISOString();
  // Un día más que `rank`, que cuenta en la fecha del país, atrás de la de UTC.
  const oldest = new Date(at.getTime() - (MAX_AGE_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
  const taken = new Set(pending.map((j) => j.id));
  const sweep = db
    .prepare(
      `SELECT id, source_id, url FROM jobs
       WHERE embedding IS NOT NULL AND COALESCE(checked_at, first_seen_at) < ? AND (${mine}) AND country IN (${enabledSql()})
         AND (published_at IS NULL OR published_at NOT GLOB '${ISO_DATE}' OR published_at >= ?)
       ORDER BY COALESCE(checked_at, first_seen_at) LIMIT ?`,
    )
    .all(sweepBefore, ...prefixes, oldest, limit) as Due[];
  return [...pending, ...sweep.filter((j) => !taken.has(j.id))].slice(0, limit);
}

/**
 * Revisa, por operador y en paralelo entre operadores, hasta `perOperator` avisos (ver `dueJobs`). Uno cerrado deja de
 * ofrecerse (`closeJob`); uno abierto, o del que no se supo, queda revisado hasta la próxima vuelta. Un bloqueo del
 * portal (403, 429) corta las revisiones de ese operador en esta corrida, para no insistir.
 */
export async function checkLiveness(
  db: DatabaseSync,
  opts: { checks?: Record<string, Check>; perOperator?: number; at?: Date; pause?: (ms: number) => Promise<unknown> } = {},
): Promise<LivenessReport> {
  const at = opts.at ?? new Date();
  const checks = opts.checks ?? liveChecks(at);
  const perOperator = opts.perOperator ?? config.livenessPerCycle;
  const pause = opts.pause ?? sleep;
  const lanes = new Map<string, string[]>();
  for (const key of Object.keys(checks)) lanes.set(operatorOf(key), [...(lanes.get(operatorOf(key)) ?? []), key]);
  const mark = db.prepare("UPDATE jobs SET checked_at = ?, checked_open = ? WHERE id = ?");
  const report: LivenessReport = {};
  await Promise.all([...lanes].map(async ([lane, keys]) => {
    const due = dueJobs(db, keys, perOperator, at);
    if (!due.length) return;
    const r: LivenessReport[string] = { checked: 0, closed: 0, unknown: 0 };
    report[lane] = r;
    for (const [i, job] of due.entries()) {
      if (i > 0) await pause(PAUSE_MS[lane] ?? DEFAULT_PAUSE_MS);
      let open: boolean | null;
      try {
        open = await checks[keyOf(job.id)]!(job);
      } catch (e) {
        if (e instanceof HttpError && (e.status === 403 || e.status === 429)) {
          r.error = e.message;
          break;
        }
        open = null;
      }
      if (open === false) {
        closeJob(db, job.id);
        r.closed++;
      } else if (open === null) r.unknown++;
      mark.run(at.toISOString(), open === null ? null : open ? 1 : 0, job.id);
      r.checked++;
    }
  }));
  return report;
}
