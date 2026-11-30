import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";

/**
 * Las cifras públicas de chambeando.app/analytics (GET /analytics.json, sin clave): solo agregados. Las personas van
 * en total y no por país, porque con pocas el desglose diría demasiado de cada una.
 */

export const ANALYTICS_DAYS = 30;
const DAY = 86_400_000;
const COUNTRIES: Record<string, string> = { CL: "Chile", MX: "México", PE: "Perú", CO: "Colombia" };

// El día de un aviso es el de su publicación en el portal. Sin fecha, o con una posterior a cuando Chambeando lo vio,
// cuenta el día en que apareció. Así una fuente nueva no amontona en su primer día los avisos que ya estaban.
const JOB_DAY = `CASE WHEN published_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
                       AND substr(published_at, 1, 10) <= substr(first_seen_at, 1, 10)
                  THEN substr(published_at, 1, 10) ELSE substr(first_seen_at, 1, 10) END`;

export type PublicStats = {
  updated_at: string;
  /** Personas con la búsqueda activa (recibiendo avisos). */
  people: number;
  /** Avisos vigentes, sin duplicados: los que Chambeando todavía puede ofrecer. */
  open_jobs: number;
  days: string[];
  countries: Array<{ country: string; name: string; open_jobs: number; new_jobs: number[] }>;
};

export function publicStats(db: DatabaseSync, at = new Date()): PublicStats {
  const today = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  // Los últimos días completos: hoy todavía se está llenando.
  const days = Array.from({ length: ANALYTICS_DAYS }, (_, i) => new Date(today - (ANALYTICS_DAYS - i) * DAY).toISOString().slice(0, 10));
  const people = (db.prepare("SELECT COUNT(*) AS n FROM users WHERE active = 1").get() as { n: number }).n;
  // Un aviso cerrado o duplicado no tiene embedding: no se ofrece a nadie.
  const open = new Map(
    (db.prepare("SELECT country, COUNT(*) AS n FROM jobs WHERE embedding IS NOT NULL GROUP BY 1").all() as Array<{ country: string; n: number }>)
      .map((r) => [r.country, r.n]),
  );
  const daily = db.prepare(
    `SELECT country, day, COUNT(*) AS n FROM (SELECT country, ${JOB_DAY} AS day FROM jobs WHERE duplicate_of IS NULL)
     WHERE day >= ? AND day <= ? GROUP BY 1, 2`,
  ).all(days[0]!, days.at(-1)!) as Array<{ country: string; day: string; n: number }>;
  const index = new Map(days.map((d, i) => [d, i]));
  const countries = Object.entries(COUNTRIES).map(([country, name]) => ({
    country, name, open_jobs: open.get(country) ?? 0, new_jobs: days.map(() => 0),
  }));
  for (const r of daily) {
    const c = countries.find((x) => x.country === r.country);
    const i = index.get(r.day);
    if (c && i !== undefined) c.new_jobs[i] = r.n;
  }
  return {
    updated_at: now(),
    people,
    open_jobs: countries.reduce((s, c) => s + c.open_jobs, 0),
    days,
    countries,
  };
}
