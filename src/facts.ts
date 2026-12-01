import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import type { Job } from "./db.ts";
import type { Complete } from "./llm.ts";
import { MAX_AGE_DAYS, normalize, type Modality } from "./text.ts";

/**
 * Lo que dice un aviso, sacado una sola vez por un modelo cuando llega: con esto los filtros descartan sin modelo lo
 * que antes descartaba el juez para cada persona (años de experiencia, práctica o empleo, atención al público). El
 * costo es por aviso y no por persona × aviso, así que no crece con la gente. Cada campo es null si el aviso no lo
 * dice; un dato que falta no descarta nada.
 */
export type JobFacts = {
  /** Años de experiencia mínimos que pide; 0 si dice sin experiencia. */
  experience: number | null;
  level: Level | null;
  modality: Modality | null;
  /** Comuna, ciudad o distrito donde se trabaja, como lo dice el aviso. */
  locality: string | null;
  /** Sueldo mensual en moneda local; si es un rango, el tope. */
  salary: number | null;
  /** Funciones que la gente suele no querer: ver TAGS. */
  tags: Tag[];
};

export const LEVELS = ["practica", "trainee", "junior", "semi_senior", "senior", "jefatura"] as const;
export type Level = (typeof LEVELS)[number];

export const TAGS = ["atencion_publico", "call_center", "ventas", "turnos_noche", "terreno"] as const;
export type Tag = (typeof TAGS)[number];

/** Cómo se reconoce cada etiqueta en lo que la persona dice que no quiere ("nada de call center"). */
const TAG_WORDS: Record<Tag, RegExp> = {
  atencion_publico: /\b(atencion|atender|trato)\b.*\b(publico|clientes?|pacientes?|usuarios?)\b|\bpublico\b/,
  call_center: /\b(call|contact) ?center\b|\btelemarketing\b|\bteleoperador/,
  ventas: /\bventas?\b|\bvender\b|\bvendedor/,
  turnos_noche: /\bnoche\b|\bnocturno/,
  terreno: /\bterreno\b/,
};

/** Las etiquetas que nombra lo que la persona no quiere. */
export function excludedTags(exclude: string[]): Set<Tag> {
  const out = new Set<Tag>();
  for (const x of exclude.map(normalize)) for (const t of TAGS) if (TAG_WORDS[t].test(x)) out.add(t);
  return out;
}

export function factsOf(job: { facts?: string | null }): JobFacts | null {
  if (!job.facts) return null;
  try {
    return JSON.parse(job.facts) as JobFacts;
  } catch {
    return null;
  }
}

export function buildFactsPrompt(jobs: Array<Pick<Job, "title" | "company" | "location" | "description">>): string {
  const list = jobs.map((j, i) =>
    [`### Aviso ${i + 1}`, `Cargo: ${j.title}`, `Empresa: ${j.company ?? "?"} | Lugar: ${j.location ?? "?"}`, j.description.slice(0, 2000)].join("\n"),
  );
  return [
    "Lees avisos de trabajo de portales de Latinoamérica y anotas datos que el aviso dice. Solo lo que dice o deja",
    "claro; si no lo dice, null. No adivines.",
    "",
    "Para cada aviso:",
    "- experiencia: años de experiencia mínimos que pide, como número (0 si dice sin experiencia o que no se requiere).",
    '- nivel: "practica" (práctica profesional, pasantía, becario), "trainee", "junior", "semi_senior", "senior" o',
    '  "jefatura" (jefe, gerente, subgerente, supervisor o coordinador de un equipo).',
    '- modalidad: "presencial", "hibrido" o "remoto".',
    "- comuna: la comuna, ciudad o distrito donde se trabaja, como lo dice el aviso. null si es remoto.",
    "- sueldo: el sueldo mensual en la moneda del aviso, como número entero; si es un rango, el tope. null si lo da por",
    "  hora, por día o por año, o si no lo dice.",
    "- funciones: las etiquetas que aplican a lo que hay que hacer en el trabajo, aunque sea una parte: atencion_publico",
    "  (atender clientes, pacientes, usuarios o público, en persona o por teléfono), call_center, ventas (vender o",
    "  cumplir metas de venta), turnos_noche, terreno (salir a terreno, visitar clientes, manejar). [] si ninguna.",
    "",
    ...list,
    "",
    `Responde solo con JSON: {"avisos":[{"n":1,"experiencia":2,"nivel":"junior","modalidad":"presencial","comuna":"Maipú","sueldo":650000,"funciones":["atencion_publico"]}]} con los ${jobs.length} avisos.`,
  ].join("\n");
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const oneOf = <T extends string>(list: readonly T[], v: unknown) => (list.includes(v as T) ? (v as T) : null);

/** Los datos de cada aviso, en orden; null el que no vino o no se entiende. */
export function parseFacts(text: string, count: number): Array<JobFacts | null> {
  const out: Array<JobFacts | null> = Array.from({ length: count }, () => null);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`El modelo no devolvió JSON: ${text.slice(0, 120)}`);
  const parsed = JSON.parse(text.slice(start, end + 1)) as { avisos?: Array<Record<string, unknown>> };
  for (const a of parsed.avisos ?? []) {
    const i = Number(a.n) - 1;
    if (i < 0 || i >= count) continue;
    const comuna = typeof a.comuna === "string" && a.comuna.trim() ? a.comuna.trim().slice(0, 60) : null;
    const salary = num(a.sueldo);
    out[i] = {
      experience: num(a.experiencia),
      level: oneOf(LEVELS, a.nivel),
      modality: oneOf(["presencial", "hibrido", "remoto"] as const, a.modalidad),
      locality: comuna,
      salary: salary ? Math.round(salary) : null,
      tags: Array.isArray(a.funciones) ? [...new Set(a.funciones.map((t) => oneOf(TAGS, t)).filter((t): t is Tag => t !== null))] : [],
    };
  }
  return out;
}

/** Avisos por llamada al modelo, llamadas en paralelo, y cuántos avisos se leen como mucho en una corrida. */
export const FACTS_BATCH = 10;
const FACTS_PARALLEL = 6;
export const FACTS_PER_RUN = 500;

/**
 * Saca los datos de los avisos abiertos que todavía no los tienen, los más nuevos primero: en una corrida normal son
 * los que acaban de llegar, y con lo que sobra se leen los que llegaron antes de que existiera la lectura. Al
 * principio solo se leían los nuevos, y a quien buscaba su primera chamba le llegaban avisos de unos días antes que
 * pedían dos años de experiencia: sin datos, el filtro no los veía (2026-12-01). Solo los que no son repetidos, de
 * países con alguien activo y que no tienen más de `MAX_AGE_DAYS` (los demás ya no se mandan). Un lote que falla se
 * reintenta una vez; si vuelve a fallar, la próxima corrida lo intenta de nuevo.
 */
export async function extractFacts(
  db: DatabaseSync,
  complete: Complete,
  opts: { model?: string; maxJobs?: number } = {},
): Promise<{ jobs: number; extracted: number; errors: number }> {
  // Un día de holgura: la fecha se compara como texto, sin la zona horaria del país.
  const publishedSince = new Date(Date.now() - (MAX_AGE_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
  const jobs = db
    .prepare(
      `SELECT id, title, company, location, description FROM jobs
       WHERE facts IS NULL AND duplicate_of IS NULL AND embedding IS NOT NULL
         AND (published_at IS NULL OR substr(published_at, 1, 10) >= ?)
         AND country IN (SELECT DISTINCT country FROM users WHERE active = 1)
       ORDER BY first_seen_at DESC LIMIT ?`,
    )
    .all(publishedSince, opts.maxJobs ?? FACTS_PER_RUN) as Array<Pick<Job, "id" | "title" | "company" | "location" | "description">>;
  const batches: Array<typeof jobs> = [];
  for (let i = 0; i < jobs.length; i += FACTS_BATCH) batches.push(jobs.slice(i, i + FACTS_BATCH));
  const save = db.prepare("UPDATE jobs SET facts = ? WHERE id = ?");
  let extracted = 0;
  let errors = 0;
  const model = opts.model ?? config.llm.factsModel;
  const run = async (batch: typeof jobs) => {
    const prompt = buildFactsPrompt(batch);
    let facts: Array<JobFacts | null>;
    try {
      facts = parseFacts(await complete(prompt, model), batch.length);
    } catch {
      try {
        facts = parseFacts(await complete(prompt, model), batch.length);
      } catch {
        errors++;
        return;
      }
    }
    batch.forEach((j, i) => {
      if (!facts[i]) return;
      save.run(JSON.stringify(facts[i]), j.id);
      extracted++;
    });
  };
  for (let i = 0; i < batches.length; i += FACTS_PARALLEL) await Promise.all(batches.slice(i, i + FACTS_PARALLEL).map(run));
  return { jobs: jobs.length, extracted, errors };
}
