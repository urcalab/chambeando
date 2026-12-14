import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { config } from "./config.ts";
import { closeJob, fromBlob, fromBlobs, getUser, now, pauseUser, resumeUser, toBlob, toBlobs, type Job, type User } from "./db.ts";
import type { Embedder } from "./embed.ts";
import type { Judge } from "./llm.ts";
import { pastFeedback, queriesOf, rank, userText } from "./match.ts";
import { jobLink } from "./feedback.ts";
import { newAppLink } from "./links.ts";
import { PORTALS, markSent, pendingJobs, salaryLine } from "./notify.ts";
import { COUNTRIES, JOB_KINDS, isEnabled, openCountriesText, publishedAgo, countryOf, countryOfKey, isAppKey, normalize, regionOf, userKey, type Country, type JobKind, type Modality, type ModalityRegions } from "./text.ts";

const SUPPORTED = () =>
  `Chamba busca avisos en ${openCountriesText()}; en los demás países de Latinoamérica la persona queda en la lista de espera.`;

/**
 * Lo que el agente necesita para contarle a alguien de un país cerrado que quedó en la lista de espera: su país y
 * dónde sí se busca. Nada si su país está abierto.
 */
export function waitlistOf(user: User): { lista_de_espera: true; pais: string; paises_abiertos: string } | Record<string, never> {
  return isEnabled(user.country) ? {} : { lista_de_espera: true, pais: COUNTRIES[user.country], paises_abiertos: openCountriesText() };
}

export class ToolError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// El número de la persona, o la clave de quien empezó en la app sin número (Vatio la manda como `$auth.subject`).
const Phone = z.string().transform(userKey).refine((p) => isAppKey(p) || p.length >= 9, "teléfono inválido");
const Modalities = z.array(z.enum(["presencial", "hibrido", "remoto"]));

/**
 * Un texto libre que se pasa del largo se corta, en vez de rechazar la llamada entera: unos estudios de más de 200
 * caracteres devolvían 422 y el agente tenía que volver a llamar (2026-12-02).
 */
const Text = (max: number) => z.string().transform((s) => s.trim().slice(0, max).trim());

const Preferences = z.object({
  phone: Phone,
  pais: z.string().optional(),
  nombre: Text(80).optional(),
  resumen: Text(1000).pipe(z.string().min(3)).optional(),
  estudios: Text(300).optional(),
  primer_trabajo: z.boolean().optional(),
  tipos: z.array(z.enum(JOB_KINDS)).optional(),
  cargos: z.array(z.string().trim().min(1)).max(10).optional(),
  regiones: z.array(z.string().trim().min(1)).max(10).optional(),
  modalidades: Modalities.optional(),
  solo_en: z
    .object({ presencial: z.array(z.string().trim().min(1)).max(10).optional(), hibrido: z.array(z.string().trim().min(1)).max(10).optional() })
    .optional(),
  comunas: z.array(z.string().trim().min(1).max(60)).max(15).optional(),
  sueldo_minimo: z.number().int().nonnegative().nullable().optional(),
  excluir: z.array(z.string().trim().min(1)).max(20).optional(),
  vaciar: z.array(z.enum(["tipos", "cargos", "regiones", "comunas", "modalidades", "sueldo_minimo", "excluir"])).optional(),
});

/** Un aviso como lo ven el agente y la app. */
export function present(j: Job, phone: string) {
  return {
    id: j.id,
    cargo: j.title,
    empresa: j.company ?? "Confidencial",
    lugar: j.location,
    modalidad: j.modality,
    jornada: j.job_type,
    // Como texto, tal como se muestra: un rango o un sueldo en dólares no caben en una cifra.
    sueldo: salaryLine(j),
    publicado: j.published_at,
    publicado_hace: publishedAgo(j.published_at, j.country),
    portal: PORTALS[j.source] ?? j.source,
    url: jobLink(phone, j),
    extracto: j.description.slice(0, 280),
  };
}

function requireUser(db: DatabaseSync, phone: string): User {
  const user = getUser(db, phone);
  if (!user) throw new ToolError(404, "Esta persona todavía no ha dicho qué busca. Pregúntale y guarda sus preferencias primero.");
  return user;
}

function userQueries(db: DatabaseSync, phone: string): Float32Array[] {
  return queriesOf(db.prepare("SELECT embedding, role_embeddings FROM users WHERE phone = ?").get(phone) as { embedding: Uint8Array; role_embeddings: Uint8Array | null });
}

/** `profileSaved` corre después de guardar un perfil, con el anterior (null si es nuevo); no debe demorar la respuesta. */
export type ToolHooks = { profileSaved?: (old: User | null, user: User) => void };

/** El perfil con los nombres de campo de `guardar_preferencias`, como lo ven el agente y la consola. */
export function preferencesOf(user: User) {
  return {
    pais: COUNTRIES[user.country], nombre: user.name, resumen: user.summary, estudios: user.studies,
    primer_trabajo: user.first_job, tipos: user.job_kinds, cargos: user.roles, regiones: user.regions,
    modalidades: user.modalities, solo_en: user.modality_regions, comunas: user.localities, sueldo_minimo: user.min_salary, excluir: user.exclude,
  };
}

/**
 * Crea o actualiza el perfil; los campos que no vienen se conservan. No busca avisos ni marca ninguno como enviado:
 * eso lo hace `guardar_preferencias`. La consola lo usa para corregir un perfil sin mostrarle nada a la persona.
 */
export function createProfileSaver(db: DatabaseSync, embed: Embedder, hooks: ToolHooks = {}) {
  /**
   * Los vectores del perfil entero y de cada cargo. Lo que no cambió se reutiliza: casi siempre el agente guarda solo
   * dónde busca, cuánto quiere ganar o qué no quiere, que no son parte del texto del perfil, y calcularlos de nuevo
   * eran unos 80 ms por texto en el modelo que comparte con la ingesta.
   */
  async function profileVectors(old: User | null, next: Parameters<typeof userText>[0]): Promise<{ vector: Float32Array; roleVectors: Float32Array[] }> {
    const text = userText(next);
    const known = new Map<string, Float32Array>();
    let vector: Float32Array | undefined;
    const stored = old
      ? (db.prepare("SELECT embedding, role_embeddings FROM users WHERE phone = ?").get(old.phone) as
          | { embedding: Uint8Array | null; role_embeddings: Uint8Array | null }
          | undefined)
      : undefined;
    if (old && stored?.embedding) {
      const profile = fromBlob(stored.embedding);
      if (userText(old) === text) vector = profile;
      const roles = stored.role_embeddings?.length ? fromBlobs(stored.role_embeddings, profile.length) : [];
      if (roles.length === old.roles.length) old.roles.forEach((r, i) => known.set(r, roles[i]!));
    }
    const missing = [...new Set(next.roles.filter((r) => !known.has(r)))];
    const texts = [...(vector ? [] : [text]), ...missing];
    const fresh = texts.length ? await embed(texts, "query") : [];
    vector ??= fresh.shift()!;
    missing.forEach((r, i) => known.set(r, fresh[i]!));
    return { vector, roleVectors: next.roles.map((r) => known.get(r)!) };
  }

  return async function saveProfile(input: unknown): Promise<{ user: User; queries: Float32Array[]; isNew: boolean }> {
    const p = Preferences.parse(input);
    // Vatio no manda una lista vacía ni un null (los toma como "no vino"), así que `comunas: []` no llegaba y el perfil
    // no cambiaba: el agente intentaba varias veces abrir la búsqueda a toda la región, sin lograrlo (conversaciones
    // del 5 al 8 de diciembre de 2026). Para quitar algo lo nombra en `vaciar`; si además lo manda con datos, valen esos.
    for (const field of p.vaciar ?? []) {
      if (p[field] != null) continue;
      (p as Record<string, unknown>)[field] = field === "sueldo_minimo" ? null : [];
    }
    const old = getUser(db, p.phone);
    // El país sale del código del número (o del que dijo su teléfono al empezar en la app); `pais` lo cambia si la
    // persona busca en otro. Un país de Latinoamérica que está cerrado no rechaza a nadie: el perfil se guarda y queda
    // en la lista de espera hasta que abra.
    const asked = p.pais ? countryOf(p.pais) : null;
    if (p.pais && !asked) throw new ToolError(422, `"${p.pais}" no es un país de Latinoamérica. ${SUPPORTED()}`);
    const country: Country | null = asked ?? old?.country ?? countryOfKey(p.phone);
    if (!country && isAppKey(p.phone)) throw new ToolError(422, `No sé en qué país busca. ${SUPPORTED()} Pregúntale y manda \`pais\`.`);
    if (!country) throw new ToolError(422, `Este número no es de Latinoamérica. ${SUPPORTED()} Si busca en uno de esos países, manda \`pais\`.`);
    const waiting = !isEnabled(country);
    const regions = (list: string[]) => [...new Set(list.map((r) => regionOf(country, r)).filter((r): r is string => r !== null))];
    const summary = p.resumen ?? old?.summary;
    if (!summary) throw new ToolError(422, "Falta `resumen`: qué trabajo busca la persona, en sus palabras.");
    const next = {
      name: p.nombre ?? old?.name ?? null,
      summary,
      studies: p.estudios ?? old?.studies ?? null,
      first_job: p.primer_trabajo ?? old?.first_job ?? null,
      job_kinds: (p.tipos ?? old?.job_kinds ?? []) as JobKind[],
      roles: p.cargos ?? old?.roles ?? [],
      // Si cambió de país, las regiones anteriores ya no aplican.
      regions: p.regiones ? regions(p.regiones) : old && old.country === country ? old.regions : [],
      modalities: (p.modalidades ?? old?.modalities ?? []) as Modality[],
      // Una lista vacía quita la restricción de esa modalidad; si no viene, se conserva.
      modality_regions: p.solo_en
        ? (Object.fromEntries(
            Object.entries(p.solo_en)
              .map(([m, list]) => [m, regions(list ?? [])] as const)
              .filter(([, list]) => list.length),
          ) as ModalityRegions)
        : old && old.country === country ? old.modality_regions : {},
      // Una lista vacía quita la restricción; si no viene, se conserva, salvo que haya cambiado de país.
      localities: p.comunas ? [...new Set(p.comunas)] : old && old.country === country ? old.localities : [],
      min_salary: p.sueldo_minimo !== undefined ? p.sueldo_minimo : (old?.min_salary ?? null),
      exclude: p.excluir ?? old?.exclude ?? [],
    };
    // Una región de `solo_en` también es de las suyas: si no, el filtro de región la descartaría antes.
    next.regions = [...new Set([...next.regions, ...Object.values(next.modality_regions).flat()])];
    // El perfil entero y cada cargo por separado: `rank` busca con los cargos, o con el perfil si no hay (ver queriesOf).
    const { vector, roleVectors } = await profileVectors(old, next);
    const t = now();
    // En un país cerrado queda en la lista de espera; en uno abierto, guardar el perfil reanuda una pausa.
    const wasWaiting = old !== null && !old.active && old.paused_reason === "pais";
    db.prepare(
      `INSERT INTO users (phone, country, name, summary, studies, first_job, job_kinds, roles, regions, modalities, modality_regions, localities,
                          min_salary, exclude, embedding, role_embeddings, active, paused_reason, paused_at, matched_until, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (phone) DO UPDATE SET
         country = excluded.country, name = excluded.name, summary = excluded.summary, studies = excluded.studies,
         first_job = excluded.first_job, job_kinds = excluded.job_kinds, roles = excluded.roles, regions = excluded.regions,
         modalities = excluded.modalities, modality_regions = excluded.modality_regions, localities = excluded.localities, min_salary = excluded.min_salary, exclude = excluded.exclude,
         embedding = excluded.embedding, role_embeddings = excluded.role_embeddings, active = excluded.active, paused_reason = excluded.paused_reason,
         paused_at = excluded.paused_at, unanswered = 0, updated_at = excluded.updated_at`,
    ).run(
      p.phone, country, next.name, next.summary, next.studies,
      next.first_job === null ? null : next.first_job ? 1 : 0, JSON.stringify(next.job_kinds), JSON.stringify(next.roles), JSON.stringify(next.regions),
      JSON.stringify(next.modalities), JSON.stringify(next.modality_regions), JSON.stringify(next.localities), next.min_salary, JSON.stringify(next.exclude), toBlob(vector!), toBlobs(roleVectors),
      waiting ? 0 : 1, waiting ? "pais" : null, waiting ? (wasWaiting ? old.paused_at : t) : null, t, t, t,
    );
    if (waiting && !wasWaiting) {
      db.prepare("INSERT INTO user_events (phone, at, kind, reason) VALUES (?, ?, 'pausa', 'pais')").run(p.phone, t);
    } else if (!waiting && old && !old.active) {
      db.prepare("INSERT INTO user_events (phone, at, kind, reason) VALUES (?, ?, 'reanuda', ?)").run(p.phone, t, old.paused_reason);
    }
    // Lo evaluado con el perfil anterior ya no vale: se olvida, y la próxima corrida vuelve a mirar los avisos
    // de los últimos 3 días con el perfil nuevo.
    if (old) {
      db.prepare("DELETE FROM deliveries WHERE phone = ? AND status IN ('pending', 'rejected', 'skipped')").run(p.phone);
      db.prepare("UPDATE users SET matched_until = ? WHERE phone = ?").run(new Date(Date.now() - 3 * 86_400_000).toISOString(), p.phone);
    }
    const user = getUser(db, p.phone)!;
    hooks.profileSaved?.(old, user);
    return { user, queries: roleVectors.length ? roleVectors : [vector!], isNew: !old };
  };
}

export function createTools(
  db: DatabaseSync,
  embed: Embedder,
  judge: Judge | null = null,
  hooks: ToolHooks = {},
  opts: { appInvites?: boolean } = {},
) {
  const saveProfile = createProfileSaver(db, embed, hooks);
  const invites = opts.appInvites ?? config.appInvites;

  /**
   * Con las invitaciones a la app (`APP_INVITES`), por WhatsApp los avisos no se muestran: la búsqueda corre igual, pero
   * lo que encuentra queda pendiente y se ve en la app. Vatio dice el canal en `canal` (`$chat.channel`).
   */
  function avisosInApp(input: unknown, phone: string): boolean {
    if (!invites || isAppKey(phone)) return false;
    const c = z.object({ canal: z.string().optional() }).safeParse(input);
    return c.success && c.data.canal === "whatsapp";
  }

  /** En vez de avisos: cuántos lo esperan en la app y un link nuevo para entrar con la búsqueda cargada. */
  function inAppReply(phone: string) {
    const pending = (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(phone) as { n: number }).n;
    return { avisos: [], en_la_app: true as const, avisos_en_la_app: pending, ...newAppLink(db, phone) };
  }

  /**
   * La persona está hablando con el agente: si su búsqueda estaba en pausa porque no respondía, vuelve. Una pausa que
   * pidió no se levanta sola. Si su país está cerrado, en vez de volver queda en la lista de espera: el agente se lo
   * cuenta con lo que devuelve la herramienta, sin el aviso de `syncCountries`.
   */
  function engaged(user: User): User {
    if (!isEnabled(user.country)) {
      if (!user.active && user.paused_reason !== "sin_respuesta") return user;
      pauseUser(db, user.phone, "pais");
      return getUser(db, user.phone)!;
    }
    if (user.active || user.paused_reason !== "sin_respuesta" || !resumeUser(db, user.phone)) return user;
    const resumed = getUser(db, user.phone)!;
    hooks.profileSaved?.(user, resumed);
    return resumed;
  }

  /**
   * La búsqueda con el perfil: marca como enviados los resultados y los devuelve para que el agente los muestre.
   * El modelo descarta primero los que no calzan con el perfil. Si falla, se entregan los más parecidos sin revisar
   * antes que dejar a la persona sin respuesta. Con `keepPending` (avisos que se ven en la app) quedan pendientes.
   */
  async function searchAndMark(user: User, queries: Float32Array[], startedAt: number, keepPending = false): Promise<ReturnType<typeof present>[]> {
    db.prepare("UPDATE users SET searched_at = ? WHERE phone = ?").run(now(), user.phone);
    const found = rank(db, user, queries, {
      limit: judge ? config.candidatesPerUser : config.maxJobsPerMessage,
      skipStatuses: ["sent", "rejected"],
    });
    // Cada aviso que sale guarda por qué: el motivo del modelo, o que salió sin revisión. Sin eso no se puede saber
    // después si un aviso que no calzaba lo aprobó el modelo o lo dejó pasar el respaldo.
    let keep = found
      .slice(0, config.maxJobsPerMessage)
      .map((f) => ({ ...f, reason: judge ? "sin revisión: el modelo falló" : "sin revisión: no hay modelo", model: null as string | null }));
    if (judge && found.length) {
      try {
        // La persona está esperando la respuesta: el modelo tiene lo que le queda a la herramienta, con su reintento
        // incluido. Guardar el perfil puede haber esperado su turno con el modelo de embeddings.
        const budgetMs = Math.max(1, config.llm.interactiveBudgetMs - (Date.now() - startedAt));
        const verdicts = await judge(user, pastFeedback(db, user.phone), found.map((f) => f.job), { budgetMs });
        const reject = db.prepare(
          // Un aviso que la corrida dejó sin revisar (`skipped`) sí lo revisó el modelo ahora.
          `INSERT INTO deliveries (phone, job_id, score, reason, status, created_at, model) VALUES (?, ?, ?, ?, 'rejected', ?, ?)
           ON CONFLICT (phone, job_id) DO UPDATE SET status = 'rejected', reason = excluded.reason, model = excluded.model
           WHERE deliveries.status = 'skipped'`,
        );
        found.forEach((f, i) => {
          if (!verdicts[i]!.ok) reject.run(user.phone, f.job.id, f.score, verdicts[i]!.reason, now(), judge.model ?? null);
        });
        keep = found
          .map((f, i) => ({ ...f, reason: verdicts[i]!.reason, model: judge.model ?? null }))
          .filter((_, i) => verdicts[i]!.ok)
          .slice(0, config.maxJobsPerMessage);
      } catch (e) {
        console.error("revisión del modelo falló en la búsqueda:", (e as Error).message);
      }
    }
    if (keepPending) {
      const pending = db.prepare(
        `INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, ?, ?, 'pending', ?)
         ON CONFLICT (phone, job_id) DO UPDATE SET status = 'pending' WHERE deliveries.status = 'skipped'`,
      );
      for (const f of keep) pending.run(user.phone, f.job.id, f.score, now());
    } else markSent(db, user.phone, keep.map((f) => f.job.id));
    const why = db.prepare("UPDATE deliveries SET score = ?, reason = ?, model = ? WHERE phone = ? AND job_id = ?");
    for (const f of keep) why.run(f.score, f.reason, f.model, user.phone, f.job.id);
    return keep.map((f) => present(f.job, user.phone));
  }

  /**
   * El aviso al que se refiere la persona. El agente puede mandar el id interno ("laborum:123") o, como el mensaje
   * automático solo muestra links, el código del link ("sjrr3muj6z") o el link entero. Solo vale un aviso que se le mandó.
   * A veces arma un id con el portal y el código del link ("chiletrabajos:b3bz8emirs"): eran 18 de los 21 errores de
   * registrar_opinion de la semana al 2 de diciembre, y esas opiniones se perdían. Vale lo que va después de los `:`.
   */
  function resolveJobId(phone: string, ref: string): string | null {
    const sent = db.prepare("SELECT job_id FROM deliveries WHERE phone = ? AND job_id = ? AND status = 'sent'");
    if (sent.get(phone, ref)) return ref;
    const token = ref.trim().replace(/\/+$/, "").split(/[/:]/).pop()!.toLowerCase();
    if (token.length >= 6) {
      const rows = db
        .prepare("SELECT job_id FROM deliveries WHERE phone = ? AND status = 'sent' AND token LIKE ? LIMIT 2")
        .all(phone, `${token}%`) as Array<{ job_id: string }>;
      if (rows.length === 1) return rows[0]!.job_id;
    }
    // A veces el agente manda algo del título ("ID 1420 SERPAJ…" llegó como "1420"): vale si calza con uno solo.
    const words = normalize(ref);
    if (words.length < 3) return null;
    const titles = db
      .prepare("SELECT d.job_id, j.title FROM deliveries d JOIN jobs j ON j.id = d.job_id WHERE d.phone = ? AND d.status = 'sent'")
      .all(phone) as Array<{ job_id: string; title: string }>;
    const hits = titles.filter((s) => ` ${normalize(s.title)} `.includes(` ${words} `));
    return hits.length === 1 ? hits[0]!.job_id : null;
  }

  return {
    /** Crea o actualiza el perfil y devuelve los avisos que ya le sirven. Los campos que no vienen se conservan. */
    async guardar_preferencias(input: unknown) {
      const startedAt = Date.now();
      const { user, queries, isNew } = await saveProfile(input);
      const saved = { guardado: true, nuevo: isNew, preferencias: preferencesOf(user) };
      // En un país cerrado no hay avisos que buscar: queda en la lista de espera.
      if (!isEnabled(user.country)) return { ...saved, ...waitlistOf(user), avisos: [] };
      if (avisosInApp(input, user.phone)) {
        await searchAndMark(user, queries, startedAt, true);
        return { ...saved, ...inAppReply(user.phone) };
      }
      return { ...saved, avisos: await searchAndMark(user, queries, startedAt) };
    },

    /** Lo que tenemos guardado de la persona, para mostrárselo. */
    async ver_perfil(input: unknown) {
      const p = z.object({ phone: Phone }).parse(input);
      const user = engaged(requireUser(db, p.phone));
      const count = (status: string) =>
        (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = ?").get(p.phone, status) as { n: number }).n;
      return {
        preferencias: preferencesOf(user),
        avisos_automaticos: user.active ? "activos" : isEnabled(user.country) ? "en pausa" : "lista de espera",
        avisos_enviados: count("sent"),
        ...waitlistOf(user),
      };
    },

    /**
     * La misma búsqueda que corre al guardar el perfil, a pedido. No hay búsquedas con otra consulta ni otra región:
     * a una psicóloga que buscó "psicóloga clínica" le llegaban técnicos en enfermería por la palabra "clínica". Para
     * buscar otra cosa, se cambia el perfil. Si desde la última búsqueda no llegó ningún aviso que pase sus filtros ni
     * hay pendientes, no se repite: `sin_novedades` le dice al agente que se lo cuente así.
     */
    async buscar_avisos(input: unknown) {
      const startedAt = Date.now();
      const p = z.object({ phone: Phone }).parse(input);
      const user = engaged(requireUser(db, p.phone));
      if (!isEnabled(user.country)) return { avisos: [], sin_novedades: false, ...waitlistOf(user) };
      const queries = userQueries(db, p.phone);
      const hasPending = db.prepare("SELECT 1 FROM deliveries WHERE phone = ? AND status = 'pending' LIMIT 1").get(p.phone);
      const fresh =
        !user.searched_at ||
        hasPending ||
        rank(db, user, queries, { since: user.searched_at, limit: 1, skipStatuses: ["sent", "rejected"] }).length > 0;
      if (avisosInApp(input, user.phone)) {
        if (fresh) await searchAndMark(user, queries, startedAt, true);
        return { ...inAppReply(user.phone), sin_novedades: !fresh };
      }
      if (!fresh) return { avisos: [], sin_novedades: true };
      return { avisos: await searchAndMark(user, queries, startedAt), sin_novedades: false };
    },

    /** Los avisos que el match dejó listos y todavía no se le mostraron. */
    async avisos_pendientes(input: unknown) {
      const p = z.object({ phone: Phone }).parse(input);
      const user = engaged(requireUser(db, p.phone));
      if (!isEnabled(user.country)) return { avisos: [], ...waitlistOf(user) };
      if (avisosInApp(input, p.phone)) return inAppReply(p.phone);
      const jobs = pendingJobs(db, p.phone, config.maxJobsPerMessage);
      markSent(db, p.phone, jobs.map((j) => j.id));
      return { avisos: jobs.map((j) => present(j, p.phone)) };
    },

    /**
     * Devuelve el aviso con su link: Vatio descarta una respuesta que trae un link que no entregó una herramienta, y el
     * de un aviso que llegó en un mensaje automático no lo entregó ninguna. Sin esto, "para postular entra al link"
     * salía sin el link (2026-12-01).
     */
    async registrar_opinion(input: unknown) {
      const p = z
        .object({
          phone: Phone,
          aviso_id: z.string(),
          // Vatio no manda los `false` en el body, y no llama a la herramienta si falta un parámetro requerido:
          // si `util` no viene, el agente dijo false.
          util: z.boolean().default(false),
          postulo: z.boolean().optional(),
          motivo: Text(300).optional(),
          cerrado: z.boolean().default(false),
        })
        .parse(input);
      const who = getUser(db, p.phone);
      if (who) engaged(who);
      const jobId = resolveJobId(p.phone, p.aviso_id);
      if (!jobId) throw new ToolError(404, `No le hemos mandado el aviso ${p.aviso_id} a esta persona.`);
      // Postular implica que le sirvió. Un dato que no viene no borra el que ya estaba.
      db.prepare(
        `UPDATE deliveries SET useful = ?, applied = COALESCE(?, applied), feedback = COALESCE(?, feedback)
         WHERE phone = ? AND job_id = ?`,
      ).run(p.util || p.postulo ? 1 : 0, p.postulo === undefined ? null : p.postulo ? 1 : 0, p.motivo ?? null, p.phone, jobId);
      // La mayoría de los portales no dice cuándo se cierra un aviso (ver `listed` en sources/types.ts): si alguien lo
      // encontró cerrado, deja de ofrecerse, como los que la ingesta ve desaparecer del listado.
      if (p.cerrado) closeJob(db, jobId);
      const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) as Job | undefined;
      return {
        registrado: true,
        ...(job ? { aviso: { cargo: job.title, empresa: job.company ?? "Confidencial", url: jobLink(p.phone, job) } } : {}),
      };
    },

    /** Pausa o reanuda los avisos automáticos. */
    async pausar_avisos(input: unknown) {
      // Como en registrar_opinion: Vatio no manda `pausar: false`, así que si no viene es reanudar.
      const p = z.object({ phone: Phone, pausar: z.boolean().default(false) }).parse(input);
      const old = requireUser(db, p.phone);
      if (p.pausar) {
        pauseUser(db, p.phone, "pedido");
        return { activo: false, ...waitlistOf(old) };
      }
      // En un país cerrado, reanudar es volver a la lista de espera: los avisos parten cuando abra.
      if (!isEnabled(old.country)) {
        pauseUser(db, p.phone, "pais");
        return { activo: false, ...waitlistOf(old) };
      }
      // Al reanudar no se mandan de golpe los avisos acumulados durante la pausa (resumeUser busca desde ahora).
      if (!resumeUser(db, p.phone)) db.prepare("UPDATE users SET matched_until = ?, updated_at = ? WHERE phone = ?").run(now(), now(), p.phone);
      hooks.profileSaved?.(old, getUser(db, p.phone)!);
      return { activo: true };
    },

    /** Borra todo lo que guardamos de la persona. */
    async borrar_mis_datos(input: unknown) {
      const p = z.object({ phone: Phone }).parse(input);
      db.prepare("DELETE FROM deliveries WHERE phone = ?").run(p.phone);
      db.prepare("DELETE FROM user_events WHERE phone = ?").run(p.phone);
      // Las sesiones de la app y sus links para entrar: borrar los datos también la cierra en todos sus dispositivos.
      db.prepare("DELETE FROM app_sessions WHERE phone = ?").run(p.phone);
      db.prepare("DELETE FROM app_links WHERE phone = ?").run(p.phone);
      const res = db.prepare("DELETE FROM users WHERE phone = ?").run(p.phone);
      return { borrado: res.changes > 0 };
    },

    /**
     * El link para entrar a la app como esta persona, sin escribir su número: Chamba lo manda por WhatsApp. Sirve una
     * vez y por una semana; si no tiene la app, la página del link la lleva a la tienda.
     */
    async link_app(input: unknown) {
      const p = z.object({ phone: Phone }).parse(input);
      if (isAppKey(p.phone)) throw new ToolError(409, "Ya está en la app: te escribe desde ahí.");
      return newAppLink(db, p.phone);
    },

    /**
     * Pidió que Chamba postule por la persona ("¿puedes postular por mí?"). Chamba no lo hace: solo se anota, con lo
     * que pidió, para saber cuántos lo quieren (`apply_requests` en las estadísticas). Se borra con sus datos.
     */
    async pide_postular(input: unknown) {
      const p = z.object({ phone: Phone, pedido: z.string().trim().max(300).nullish() }).parse(input);
      db.prepare("INSERT INTO user_events (phone, at, kind, reason) VALUES (?, ?, 'pide_postular', ?)").run(p.phone, now(), p.pedido || null);
      return { anotado: true };
    },
  };
}

export type Tools = ReturnType<typeof createTools>;

/**
 * Lo único que Chamba hace por WhatsApp con `APP_ONLY`: borrar los datos de quien lo pida, y anotar lo que cuenta de un
 * aviso que ya le llegó ("me sirvió el 3", "ya postulé"), que con WhatsApp en pausa se perdía.
 */
const WHATSAPP_TOOLS_APP_ONLY = new Set(["borrar_mis_datos", "registrar_opinion"]);

/**
 * Con Chamba solo en la app (`APP_ONLY`), una herramienta usada en una conversación de WhatsApp no hace lo suyo:
 * responde `solo_app` con un link nuevo para entrar a la app con la búsqueda cargada, que el agente le manda (también
 * a quien todavía no tiene perfil: entra y empieza ahí). Con WhatsApp cerrado a gente nueva (`closed`), lo mismo, pero
 * solo a quien no tiene su búsqueda por WhatsApp (`notOnWhatsapp`). Vatio dice el canal en `canal`
 * (`$chat.channel`), que en WhatsApp viene de Meta y no se puede falsificar. null si la herramienta sigue de largo.
 */
export function appOnlyReply(
  db: DatabaseSync,
  tool: string,
  input: unknown,
  appOnly = config.appOnly,
  closed = config.whatsappClosed,
): { solo_app: true; link: string; vence: string } | null {
  if (!(appOnly || closed) || WHATSAPP_TOOLS_APP_ONLY.has(tool)) return null;
  const p = z.object({ phone: Phone, canal: z.string().optional() }).safeParse(input);
  if (!p.success || p.data.canal !== "whatsapp" || isAppKey(p.data.phone)) return null;
  if (!appOnly && !notOnWhatsapp(db, p.data.phone)) return null;
  return { solo_app: true, ...newAppLink(db, p.data.phone) };
}

/**
 * Si un número de WhatsApp no tiene ahí su búsqueda: nunca la guardó (alguien nuevo) o ya entró a la app. Con WhatsApp
 * cerrado a gente nueva, a ellos Chamba los manda a la app; los demás siguen por WhatsApp hasta la mudanza.
 */
export function notOnWhatsapp(db: DatabaseSync, phone: string): boolean {
  return !getUser(db, phone) || db.prepare("SELECT 1 FROM app_sessions WHERE phone = ? LIMIT 1").get(phone) !== undefined;
}
