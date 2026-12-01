import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { fromBlob, fromBlobs, now, rowToUser, toBlobs, type Job, type User } from "./db.ts";
import { dot, type Embedder } from "./embed.ts";
import { excludedTags, factsOf } from "./facts.ts";
import type { Judge, PastFeedback } from "./llm.ts";
import { acceptedModalities, daysSincePublished, jobKind, MAX_AGE_DAYS, modalityRegionOk, normalize, regionMatches } from "./text.ts";

const KIND_WORDS = { practica: "práctica profesional", part_time: "part-time, medio tiempo", full_time: "tiempo completo" };

export function userText(u: Pick<User, "roles" | "summary" | "studies" | "first_job" | "job_kinds">): string {
  return [
    u.roles.join(", "),
    u.summary,
    u.studies ? `Estudios: ${u.studies}` : "",
    u.first_job ? "Primer trabajo, sin experiencia, junior" : "",
    u.job_kinds.map((k) => KIND_WORDS[k]).join(", "),
  ]
    .filter(Boolean)
    .join(". ");
}

/** Palabras de lugar que no dicen la comuna: "Lima" o "Ciudad de México" a secas pueden ser cualquier distrito. */
const BROAD_PLACES = new Set(["santiago", "gran", "chile", "rm", "metropolitana", "lima", "peru", "bogota", "colombia", "mexico", "ciudad", "cdmx"]);
const PLACE_FILLER = new Set(["de", "del", "la", "las", "los", "el", "y"]);
const placeWords = (s: string) => normalize(s).split(" ").filter((w) => w && !PLACE_FILLER.has(w));

/**
 * Si el aviso es en una comuna que la persona no nombró. El lugar sale de lo que dice el portal (`jobs.locality`, las
 * palabras del lugar sin la región) y de la comuna que sacó la extracción; una comuna de la persona calza si todas sus
 * palabras están ahí ("Viña del Mar" en "Viña del Mar, Valparaíso"). Sin comuna en el aviso no se sabe: no descarta.
 * Las comunas vecinas que le sirven las guarda el agente en la misma lista.
 *
 * "Santiago" a secas cuenta como la comuna de Santiago (Santiago Centro). Antes no descartaba, porque a veces es toda
 * la ciudad, y a quien pidió comunas de la zona sur o de Quinta Normal le llegaban avisos que resultaban lejos
 * ("la comuna, muy lejos", 2026-12-01). Quien nombró comunas pidió no ir lejos: un aviso que no dice dónde dentro de
 * la ciudad le llega solo si tiene Santiago o Santiago Centro.
 */
export function elsewhere(localities: string[], job: Pick<Job, "locality" | "facts">): boolean {
  if (!localities.length) return false;
  const places = new Set([...placeWords(job.locality ?? ""), ...placeWords(factsOf(job)?.locality ?? "")]);
  if (![...places].some((w) => !BROAD_PLACES.has(w))) {
    if (!places.has("santiago")) return false;
    places.add("centro");
  }
  return !localities.some((l) => {
    const words = placeWords(l);
    return words.length > 0 && words.every((w) => places.has(w));
  });
}

/**
 * Filtros duros: solo descartan cuando el aviso dice explícitamente algo que la persona no quiere.
 * Un dato que el aviso no informa (región, modalidad, sueldo) no descarta. Lo que el portal no trae en sus campos se
 * completa con lo que la extracción leyó en el aviso (facts.ts): modalidad, sueldo, experiencia, nivel y funciones.
 */
export function passesFilters(
  user: Pick<User, "regions" | "modalities" | "modality_regions" | "min_salary" | "exclude" | "job_kinds" | "first_job" | "localities">,
  job: Pick<Job, "title" | "region" | "modality" | "salary" | "job_type"> & Partial<Pick<Job, "locality" | "facts">>,
): boolean {
  const facts = factsOf(job);
  const modality = job.modality ?? facts?.modality ?? null;
  const kind = jobKind(job.job_type, job.title) ?? (facts?.level === "practica" ? "practica" : null);
  if (user.job_kinds.length && kind && !user.job_kinds.includes(kind)) return false;
  if (user.job_kinds.length && facts?.level === "practica" && !user.job_kinds.includes("practica")) return false;
  // Quien solo busca práctica no quiere un empleo de nivel definido (trainee puede ser para recién egresados: pasa).
  if (user.job_kinds.length === 1 && user.job_kinds[0] === "practica" && facts?.level && !["practica", "trainee"].includes(facts.level)) {
    return false;
  }
  if (user.first_job === true && facts && ((facts.experience ?? 0) > 1 || ["semi_senior", "senior", "jefatura"].includes(facts.level ?? ""))) {
    return false;
  }
  if (user.regions.length && job.region && modality !== "remoto" && !regionMatches(user.regions, job.region)) {
    return false;
  }
  if (user.modalities.length && modality && !acceptedModalities(user.modalities).includes(modality)) return false;
  if (modality && job.region && !modalityRegionOk(user, modality, job.region)) return false;
  if (modality !== "remoto" && elsewhere(user.localities, job)) return false;
  const salary = job.salary ?? facts?.salary ?? null;
  if (user.min_salary && salary && salary < user.min_salary) return false;
  const title = ` ${normalize(job.title)} `;
  if (user.exclude.some((x) => normalize(x) && title.includes(` ${normalize(x)} `))) return false;
  if (facts?.tags.length) {
    const unwanted = excludedTags(user.exclude);
    if (facts.tags.some((t) => unwanted.has(t))) return false;
  }
  return true;
}

export type Scored = { job: Job; score: number };

/**
 * Con qué se buscan avisos para una persona: un vector por cada uno de sus cargos, o el del perfil entero si no dijo
 * cargos. Con el del perfil, los cargos de quien busca varias cosas se promediaban, y el resumen (sueldo, lugar,
 * modalidad, que ya filtran los filtros duros) pesaba más que el trabajo: a una historiadora que buscaba archivo o
 * administración le salían avisos de desarrollo, que se parecen un poco a todo. Sumar el del perfil a los de los
 * cargos no lo arregla, porque esos avisos le siguen ganando por parecido con el perfil.
 */
export function queriesOf(r: { embedding: Uint8Array; role_embeddings?: Uint8Array | null }): Float32Array[] {
  const profile = fromBlob(r.embedding);
  return r.role_embeddings?.length ? fromBlobs(r.role_embeddings, profile.length) : [profile];
}

/** Calcula los vectores por cargo de quien todavía no los tiene (perfiles guardados antes de que existieran). */
export async function fillRoleVectors(db: DatabaseSync, embed: Embedder): Promise<number> {
  // Sin cargos no hay nada que calcular (y SQLite guarda el blob vacío como NULL).
  const rows = db.prepare("SELECT phone, roles FROM users WHERE role_embeddings IS NULL AND roles != '[]'").all() as Array<{ phone: string; roles: string }>;
  const save = db.prepare("UPDATE users SET role_embeddings = ? WHERE phone = ?");
  for (const r of rows) save.run(toBlobs(await embed(JSON.parse(r.roles) as string[], "query")), r.phone);
  return rows.length;
}

/**
 * Los avisos más parecidos a la persona que pasan los filtros, que no tienen más de `MAX_AGE_DAYS` y que todavía no
 * recibió. Cada aviso vale lo que su mejor parecido con `queries` (ver `queriesOf`).
 */
export function rank(
  db: DatabaseSync,
  user: User,
  queries: Float32Array[],
  opts: { since?: string; limit: number; skipStatuses: string[] },
): Scored[] {
  const marks = opts.skipStatuses.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT j.* FROM jobs j
       WHERE j.country = ? AND j.first_seen_at > ? AND j.duplicate_of IS NULL AND j.embedding IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM deliveries d
                         WHERE d.phone = ? AND d.job_id = j.id AND d.status IN (${marks}))`,
    )
    .all(user.country, opts.since ?? "", user.phone, ...opts.skipStatuses) as Array<Job & { embedding: Uint8Array }>;
  const scored: Scored[] = [];
  for (const row of rows) {
    if ((daysSincePublished(row.published_at, user.country) ?? 0) > MAX_AGE_DAYS) continue;
    if (!passesFilters(user, row)) continue;
    const { embedding, ...job } = row;
    const v = fromBlob(embedding);
    scored.push({ job, score: Math.max(...queries.map((q) => dot(q, v))) });
  }
  scored.sort((a, b) => b.score - a.score);
  // Los portales republican el mismo aviso con otro id: se deja solo el primero de cada uno.
  const seen = new Set<string>();
  const unique: Scored[] = [];
  for (const s of scored) {
    const key = normalize(`${s.job.title}|${s.job.company ?? ""}|${s.job.location ?? ""}`);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(s);
    if (unique.length === opts.limit) break;
  }
  return unique;
}

/**
 * El juez solo revisa los candidatos que están entre los más parecidos que ha tenido cada persona: el 30% de arriba
 * de sus últimos candidatos. Cada hora entran los 8 avisos nuevos más parecidos aunque ninguno se acerque, y el juez
 * rechazaba casi todos: en la semana del 24 de noviembre, de cada persona, casi todos los rechazados tenían menos
 * parecido que el peor aprobado, y con este corte se mantenían todos los aprobados con un 70% menos de llamadas.
 * El corte es relativo a cada persona porque el parecido de e5 no se compara entre perfiles (los aprobados de una
 * historiadora parten en 0,82 y los rechazados de un desarrollador llegan a 0,90). Los que no pasan quedan como
 * `skipped`, con su parecido, para que el corte siga midiéndose sobre todos los candidatos y no suba solo.
 * Con menos de `JUDGE_MIN_HISTORY` candidatos (un perfil nuevo o recién cambiado) se juzgan todos.
 */
export const JUDGE_TOP_SHARE = 0.3;
export const JUDGE_HISTORY = 300;
export const JUDGE_MIN_HISTORY = 100;

/** El parecido mínimo para que un candidato de esta persona vaya al juez; null si todavía no hay historia. */
export function judgeCutoff(db: DatabaseSync, phone: string): number | null {
  const scores = (
    db.prepare("SELECT score FROM deliveries WHERE phone = ? AND score IS NOT NULL ORDER BY created_at DESC LIMIT ?").all(phone, JUDGE_HISTORY) as Array<{ score: number }>
  )
    .map((r) => r.score)
    .sort((a, b) => b - a);
  if (scores.length < JUDGE_MIN_HISTORY) return null;
  return scores[Math.ceil(scores.length * JUDGE_TOP_SHARE) - 1]!;
}

export function pastFeedback(db: DatabaseSync, phone: string): PastFeedback[] {
  const rows = db
    .prepare(
      `SELECT j.title, d.useful, d.feedback FROM deliveries d JOIN jobs j ON j.id = d.job_id
       WHERE d.phone = ? AND d.useful IS NOT NULL ORDER BY d.sent_at DESC LIMIT 8`,
    )
    .all(phone) as Array<{ title: string; useful: number; feedback: string | null }>;
  return rows.map((r) => ({ title: r.title, useful: r.useful === 1, feedback: r.feedback }));
}

/**
 * Evalúa para cada persona activa los avisos que llegaron desde su última corrida y deja
 * como `pending` los que el modelo aprueba. Devuelve cuántos quedaron por mandar.
 */
export async function matchAll(
  db: DatabaseSync,
  judge: Judge | null,
): Promise<{ users: number; pending: number; skipped: number; errors: string[] }> {
  const users = (db.prepare("SELECT * FROM users WHERE active = 1 AND embedding IS NOT NULL").all() as any[]).map(
    (r) => ({ user: rowToUser(r), queries: queriesOf(r) }),
  );
  const record = db.prepare(
    `INSERT OR IGNORE INTO deliveries (phone, job_id, score, reason, status, created_at, model) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const advance = db.prepare("UPDATE users SET matched_until = ? WHERE phone = ?");
  let pending = 0;
  let skipped = 0;
  const errors: string[] = [];
  for (const { user, queries } of users) {
    const startedAt = now();
    const candidates = rank(db, user, queries, {
      since: user.matched_until,
      limit: config.candidatesPerUser,
      skipStatuses: ["pending", "sent", "rejected", "skipped"],
    });
    if (candidates.length) {
      try {
        const cutoff = judge ? judgeCutoff(db, user.phone) : null;
        const judged = cutoff === null ? candidates : candidates.filter((c) => c.score >= cutoff);
        // Sin modelo configurado se mandan los 3 más parecidos, sin revisión.
        const verdicts = !judged.length
          ? []
          : judge
            ? await judge(user, pastFeedback(db, user.phone), judged.map((c) => c.job))
            : judged.map((_, i) => ({ ok: i < 3, reason: "" }));
        judged.forEach((c, i) => {
          const v = verdicts[i]!;
          record.run(user.phone, c.job.id, c.score, v.reason, v.ok ? "pending" : "rejected", now(), judge?.model ?? null);
          if (v.ok) pending++;
        });
        for (const c of candidates.slice(judged.length)) {
          record.run(user.phone, c.job.id, c.score, null, "skipped", now(), null);
          skipped++;
        }
      } catch (e) {
        // No se avanza el cursor: estos avisos se vuelven a evaluar en la próxima corrida.
        errors.push(`${user.phone.slice(0, 5)}…: ${(e as Error).message}`);
        continue;
      }
    }
    advance.run(startedAt, user.phone);
  }
  return { users: users.length, pending, skipped, errors };
}
