import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { fromBlob, fromBlobs, now, rowToUser, toBlobs, type Job, type User } from "./db.ts";
import { dot, type Embedder } from "./embed.ts";
import { excludedTags, factsOf } from "./facts.ts";
import { companyKey, differentSalary, localityOf, sameLocality } from "./ingest.ts";
import type { Judge, PastFeedback } from "./llm.ts";
import { acceptedModalities, enabledSql, jobKind, localNow, MAX_AGE_DAYS, modalityRegionOk, normalize, regionMatches } from "./text.ts";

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

/** Todas las columnas de `jobs` menos la descripción, que es lo más pesado y solo hace falta en los que se entregan. */
const LIGHT_COLUMNS = [
  "id", "source", "source_id", "country", "url", "title", "company", "location", "region", "modality", "job_type", "salary",
  "published_at", "first_seen_at", "dedupe_key", "locality", "duplicate_of", "facts", "embedding",
].map((c) => `j.${c}`).join(", ");

/** Una fecha que empieza como ISO (2026-12-01…): las demás no se pueden comparar como texto y las revisa `rank`. */
/** Un `published_at` que empieza con una fecha ISO, para GLOB: el corte por antigüedad solo vale para esos. */
export const ISO_DATE = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*";

/** El vector de un blob de SQLite, sin copiarlo si viene alineado a 4 bytes (casi siempre). */
function vectorOf(b: Uint8Array): Float32Array {
  return b.byteOffset % 4 === 0 ? new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4) : fromBlob(b);
}

/**
 * Cuánto parecido pierde un aviso por cada día desde que se publicó, solo para ordenar (el `score` que se guarda es el
 * parecido tal cual, que usa `judgeCutoff`). Al guardar un perfil se busca en el último mes, y como los avisos de dos a
 * cuatro semanas son muchos más que los de esta semana, casi todo lo que se mostraba era de hace 10 a 15 días; la gente
 * lo notaba y pedía los más recientes (conversaciones del 5 al 8 de diciembre de 2026). Entre los más parecidos de una
 * persona el parecido varía unas centésimas: un aviso de hace 20 días pierde 0,02 frente a uno de hoy.
 */
export const AGE_WEIGHT = 0.001;

/** Días desde que se publicó el aviso, o desde que lo vimos si el portal no trae la fecha. */
function ageDays(row: Pick<Job, "published_at" | "first_seen_at">, today: number): number {
  const published = row.published_at && /^\d{4}-\d{2}-\d{2}/.test(row.published_at) ? Date.parse(`${row.published_at.slice(0, 10)}T00:00:00Z`) : NaN;
  const at = Number.isNaN(published) ? Date.parse(row.first_seen_at) : published;
  return Number.isNaN(at) ? 0 : Math.min(MAX_AGE_DAYS, Math.max(0, (today - at) / 86_400_000));
}

type AdShape = Pick<Job, "title" | "company" | "location" | "region" | "salary"> & Partial<Pick<Job, "modality" | "facts">>;

/** Remoto según el portal o, si no lo dice, según lo que la extracción leyó en el aviso, como en `passesFilters`. */
function remote(ad: AdShape): boolean {
  return (ad.modality ?? factsOf(ad)?.modality ?? null) === "remoto";
}

/** La misma empresa escrita de otra forma: una dice todas las palabras de la otra ("Teleductos", "Gtd Teleductos S.A"). */
function sameCompany(a: string | null, b: string | null): boolean {
  const x = companyKey(a);
  const y = companyKey(b);
  if (x === y) return true;
  if (!x || !y) return false;
  const [short, long] = x.length <= y.length ? [x.split(" "), y.split(" ")] : [y.split(" "), x.split(" ")];
  return short.every((w) => long.includes(w));
}

/**
 * Dos avisos que para la persona son el mismo: igual cargo, de la misma empresa aunque un portal la escriba de otra
 * forma, en el mismo lugar y sin sueldos que no puedan ser del mismo aviso. Lo que `dedupeKey` no junta al guardar
 * porque la empresa viene escrita distinto, o porque la misma empresa lo republicó: a una persona le llegaron
 * "Analista de Ciberseguridad" de Teleductos y de Gtd Teleductos S.A en el mismo mensaje (2026-12-07).
 */
export function sameAd(a: AdShape, b: AdShape): boolean {
  if (normalize(a.title) !== normalize(b.title)) return false;
  if (!sameCompany(a.company, b.company) || differentSalary(a.salary, b.salary)) return false;
  // Un aviso remoto que la empresa publica en varias ciudades es uno solo, y a quien busca en otra le llegan todas: a
  // alguien de Calama le llegó el mismo "Vendedor, ventas por internet" de Copiapó, Santiago y Arica (2026-12-09). Sin
  // empresa no hay cómo saber que es la misma, así que entre confidenciales sigue contando el lugar.
  if (remote(a) && remote(b) && companyKey(a.company)) return true;
  if (a.region && b.region && a.region !== b.region) return false;
  return sameLocality(localityOf(a), localityOf(b));
}

/**
 * Los avisos más parecidos a la persona que pasan los filtros, que no tienen más de `MAX_AGE_DAYS` y que todavía no
 * recibió. Cada aviso vale lo que su mejor parecido con `queries` (ver `queriesOf`), y se ordenan con una ventaja para
 * los más nuevos (`AGE_WEIGHT`). Uno que es el mismo que otro de la lista, o que otro que ya le mandamos (`sameAd`),
 * no sale.
 *
 * Al guardar un perfil se recorren todos los avisos de su país (unos 20.000 de Chile en diciembre de 2026), y esto
 * corre sin soltar el proceso: mientras dura, ninguna otra llamada se atiende. Antes se leían enteros, con la
 * descripción, y se filtraban todos antes de ordenarlos: más de un segundo por búsqueda, y `registrar_opinion`, que
 * solo actualiza una fila, llegaba a tardar 4,5 segundos esperando su turno. Ahora la base descarta los avisos viejos,
 * se ordena por parecido y los filtros (que leen el JSON de la extracción) se aplican de arriba hacia abajo hasta
 * juntar `limit`. La descripción se lee al final, solo de esos.
 */
export function rank(
  db: DatabaseSync,
  user: User,
  queries: Float32Array[],
  opts: { since?: string; limit: number; skipStatuses: string[] },
): Scored[] {
  const marks = opts.skipStatuses.map(() => "?").join(",");
  // El mismo corte de daysSincePublished, calculado una vez: por aviso armaba un Intl.DateTimeFormat, y eso era casi
  // todo el tiempo de la búsqueda. Una fecha que no empieza como ISO no se descarta, como allá.
  const today = Date.parse(`${localNow(user.country).date}T00:00:00Z`);
  const oldest = new Date(today - MAX_AGE_DAYS * 86_400_000).toISOString().slice(0, 10);
  const rows = db
    .prepare(
      `SELECT ${LIGHT_COLUMNS} FROM jobs j
       WHERE j.country = ? AND j.first_seen_at > ? AND j.duplicate_of IS NULL AND j.embedding IS NOT NULL
         AND (j.published_at IS NULL OR j.published_at NOT GLOB '${ISO_DATE}' OR j.published_at >= ?)
         AND NOT EXISTS (SELECT 1 FROM deliveries d
                         WHERE d.phone = ? AND d.job_id = j.id AND d.status IN (${marks}))`,
    )
    .all(user.country, opts.since ?? "", oldest, user.phone, ...opts.skipStatuses) as Array<Omit<Job, "description"> & { embedding: Uint8Array }>;
  const scored: Array<{ row: (typeof rows)[number]; score: number; order: number }> = [];
  for (const row of rows) {
    const v = vectorOf(row.embedding);
    let score = -Infinity;
    for (const q of queries) score = Math.max(score, dot(q, v));
    scored.push({ row, score, order: score - AGE_WEIGHT * ageDays(row, today) });
  }
  scored.sort((a, b) => b.order - a.order);
  // Los portales republican el mismo aviso con otro id: se deja solo el primero de cada uno, y si no se le vuelven a
  // ofrecer los que ya recibió, tampoco vuelve uno que le llegó desde otro portal.
  const seen = new Map<string, Array<AdShape & { id: string }>>();
  const remember = (ad: AdShape & { id: string }) => {
    const title = normalize(ad.title);
    seen.set(title, [...(seen.get(title) ?? []), ad]);
  };
  if (opts.skipStatuses.includes("sent")) {
    const sent = db
      .prepare(
        `SELECT j.id, j.title, j.company, j.location, j.region, j.salary, j.modality, j.facts FROM deliveries d JOIN jobs j ON j.id = d.job_id
         WHERE d.phone = ? AND d.status = 'sent'`,
      )
      .all(user.phone) as Array<AdShape & { id: string }>;
    for (const ad of sent) remember(ad);
  }
  const picked: typeof scored = [];
  for (const s of scored) {
    if (!passesFilters(user, s.row)) continue;
    if ((seen.get(normalize(s.row.title)) ?? []).some((other) => other.id !== s.row.id && sameAd(s.row, other))) continue;
    remember(s.row);
    picked.push(s);
    if (picked.length === opts.limit) break;
  }
  if (!picked.length) return [];
  const described = new Map(
    (db.prepare(`SELECT id, description FROM jobs WHERE id IN (${picked.map(() => "?").join(",")})`).all(...picked.map((s) => s.row.id)) as Array<{
      id: string;
      description: string;
    }>).map((r) => [r.id, r.description]),
  );
  return picked.map(({ row, score }) => {
    const { embedding: _e, ...job } = row;
    return { job: { ...job, description: described.get(job.id) ?? "" }, score };
  });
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
  // Solo en los países abiertos: quien sigue activo en uno cerrado espera el aviso de `syncCountries`.
  const users = (db.prepare(`SELECT * FROM users WHERE active = 1 AND embedding IS NOT NULL AND country IN (${enabledSql()})`).all() as any[]).map(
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
