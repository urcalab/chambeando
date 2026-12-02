import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import { PORTALS } from "./notify.ts";
import { COUNTRIES as NAMES, ENABLED_COUNTRIES, enabledSql } from "./text.ts";

/**
 * Las cifras públicas de chambeando.app/analytics (GET /analytics.json, sin clave): solo agregados. Las personas van
 * en total y no por país, porque con pocas el desglose diría demasiado de cada una.
 */

export const ANALYTICS_DAYS = 30;
/** Los días que miran las cifras de cada portal: los avisos nuevos al día y las revisiones de si siguen publicados. */
export const PORTAL_DAYS = 7;
/** Con menos avisos que estos, una proporción de un portal sería ruido: va null. */
export const PORTAL_MIN_SAMPLE = 20;
const DAY = 86_400_000;
/** Solo los países abiertos: los avisos que quedan de uno cerrado ya no se ofrecen. */
const COUNTRIES = (): Record<string, string> => Object.fromEntries(ENABLED_COUNTRIES.map((c) => [c, NAMES[c]]));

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
  /** null: Chambeando todavía no leía ningún portal del país ese día. */
  countries: Array<{ country: string; name: string; open_jobs: number; new_jobs: Array<number | null> }>;
  /** Cada portal en cada país, en el orden de `countries` y de más avisos vigentes a menos. */
  portals: PortalStats[];
};

/** Las proporciones van de 0 a 1, y en null si hay menos de `PORTAL_MIN_SAMPLE` avisos para calcularlas. */
export type PortalStats = {
  source: string;
  name: string;
  country: string;
  open_jobs: number;
  /** Avisos nuevos al día, en promedio, en los últimos `PORTAL_DAYS` días completos; null si todavía no se leía. */
  new_per_day: number | null;
  /** De los vigentes, los que dicen el sueldo: el portal aparte, o el modelo que lee cada aviso en la descripción. */
  with_salary: number | null;
  /** De los vigentes que el modelo ya leyó, los que dicen que no piden experiencia. */
  no_experience: number | null;
  /**
   * Avisos que se le preguntaron al portal en los últimos `PORTAL_DAYS` días (liveness.ts) y respondió si seguían
   * publicados, y de esos los que ya se habían cerrado. Get on Board y Empleos Públicos no se preguntan: se leen
   * enteros cada hora.
   */
  checked: number;
  closed: number | null;
};

export function publicStats(db: DatabaseSync, at = new Date()): PublicStats {
  const today = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  // Los últimos días completos: hoy todavía se está llenando.
  const days = Array.from({ length: ANALYTICS_DAYS }, (_, i) => new Date(today - (ANALYTICS_DAYS - i) * DAY).toISOString().slice(0, 10));
  const people = (db.prepare(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND country IN (${enabledSql()})`).get() as { n: number }).n;
  // Un aviso cerrado o duplicado no tiene embedding: no se ofrece a nadie.
  const open = new Map(
    (db.prepare("SELECT country, COUNT(*) AS n FROM jobs WHERE embedding IS NOT NULL GROUP BY 1").all() as Array<{ country: string; n: number }>)
      .map((r) => [r.country, r.n]),
  );
  // Un portal cuenta desde el día en que Chambeando empezó a leerlo: de los días anteriores solo vería los avisos que
  // siguen abiertos, y esos días quedarían cortos. Pasados los 45 días que se guardan los avisos, cuentan todos.
  const since = `SELECT source, country, substr(MIN(first_seen_at), 1, 10) AS since FROM jobs GROUP BY 1, 2`;
  const starts = new Map<string, string>();
  for (const r of db.prepare(since).all() as Array<{ country: string; since: string }>) {
    if (!starts.has(r.country) || r.since < starts.get(r.country)!) starts.set(r.country, r.since);
  }
  const daily = db.prepare(
    `SELECT j.source, j.country, j.day, COUNT(*) AS n
     FROM (SELECT source, country, ${JOB_DAY} AS day FROM jobs WHERE duplicate_of IS NULL) j JOIN (${since}) s USING (source, country)
     WHERE j.day >= s.since AND j.day >= ? AND j.day <= ? GROUP BY 1, 2, 3`,
  ).all(days[0]!, days.at(-1)!) as Array<{ source: string; country: string; day: string; n: number }>;
  const index = new Map(days.map((d, i) => [d, i]));
  const countries = Object.entries(COUNTRIES()).map(([country, name]) => {
    const start = starts.get(country);
    return { country, name, open_jobs: open.get(country) ?? 0, new_jobs: days.map((d) => (start && d >= start ? 0 : null)) as Array<number | null> };
  });
  for (const r of daily) {
    const c = countries.find((x) => x.country === r.country);
    const i = index.get(r.day);
    if (c && i !== undefined) c.new_jobs[i] = (c.new_jobs[i] ?? 0) + r.n;
  }
  return {
    updated_at: now(),
    people,
    open_jobs: countries.reduce((s, c) => s + c.open_jobs, 0),
    days,
    countries,
    portals: portalStats(db, at, days, daily, since),
  };
}

const key = (r: { source: string; country: string }) => `${r.source}|${r.country}`;

function portalStats(
  db: DatabaseSync,
  at: Date,
  days: string[],
  daily: Array<{ source: string; country: string; day: string; n: number }>,
  since: string,
): PortalStats[] {
  const share = (part: number, whole: number) => (whole >= PORTAL_MIN_SAMPLE ? part / whole : null);
  // Lo que el modelo anotó de cada aviso (facts.ts). Un JSON roto no tira abajo la página: cuenta como no leído.
  const fact = (path: string) => `CASE WHEN json_valid(facts) THEN json_extract(facts, '${path}') END`;
  const open = new Map(
    (db.prepare(
      `SELECT source, country, COUNT(*) AS open, SUM(salary > 0 OR ${fact("$.salary")} > 0) AS salary,
              SUM(json_valid(facts)) AS read, SUM(${fact("$.experience")} = 0) AS no_experience
       FROM jobs WHERE embedding IS NOT NULL GROUP BY 1, 2`,
    ).all() as Array<{ source: string; country: string; open: number; salary: number; read: number; no_experience: number }>)
      .map((r) => [key(r), r]),
  );
  // Solo las revisiones en que el portal respondió claro: si una revisión que no supo contara como abierta, un portal
  // que cambió su página saldría con 0% de cerrados.
  const checks = new Map(
    (db.prepare(
      `SELECT source, country, COUNT(*) AS checked, SUM(checked_open = 0) AS closed FROM jobs
       WHERE checked_at >= ? AND checked_open IS NOT NULL GROUP BY 1, 2`,
    ).all(new Date(at.getTime() - PORTAL_DAYS * DAY).toISOString()) as Array<{ source: string; country: string; checked: number; closed: number }>)
      .map((r) => [key(r), r]),
  );
  const recent = days.slice(-PORTAL_DAYS);
  const order = Object.keys(COUNTRIES());
  return (db.prepare(since).all() as Array<{ source: string; country: string; since: string }>)
    .filter((p) => order.includes(p.country))
    .map((p) => {
      const o = open.get(key(p));
      const c = checks.get(key(p));
      const counted = recent.filter((d) => d >= p.since);
      const added = daily.filter((r) => r.source === p.source && r.country === p.country && recent.includes(r.day)).reduce((s, r) => s + r.n, 0);
      return {
        source: p.source,
        name: (PORTALS[p.source] ?? p.source).replace(/^la /, ""),
        country: p.country,
        open_jobs: o?.open ?? 0,
        new_per_day: counted.length ? Math.round(added / counted.length) : null,
        with_salary: share(o?.salary ?? 0, o?.open ?? 0),
        no_experience: share(o?.no_experience ?? 0, o?.read ?? 0),
        checked: c?.checked ?? 0,
        closed: share(c?.closed ?? 0, c?.checked ?? 0),
      };
    })
    .sort((a, b) => order.indexOf(a.country) - order.indexOf(b.country) || b.open_jobs - a.open_jobs);
}
