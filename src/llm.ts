import { config } from "./config.ts";
import type { Job, User } from "./db.ts";
import { factsOf } from "./facts.ts";
import { COUNTRIES, acceptedModalities } from "./text.ts";

export type Verdict = { ok: boolean; reason: string };
export type PastFeedback = { title: string; useful: boolean; feedback: string | null };

/**
 * Decide cuáles de los avisos candidatos le sirven de verdad a un usuario. `model` queda anotado en cada aviso.
 * `budgetMs`: el tiempo que tiene en total, reintento incluido; sin él, el de una corrida.
 */
export type Judge = ((user: User, past: PastFeedback[], jobs: Job[], opts?: { budgetMs?: number }) => Promise<Verdict[]>) & { model?: string };

/** El lugar del aviso, con la comuna que sacó la extracción si el portal no la dice. */
function placeOf(j: Job): string {
  const comuna = factsOf(j)?.locality;
  if (!j.location) return comuna ?? "?";
  return comuna && !j.location.toLowerCase().includes(comuna.toLowerCase()) ? `${j.location} (${comuna})` : j.location;
}

export function buildPrompt(user: User, past: PastFeedback[], jobs: Job[]): string {
  const profile = [
    `País: ${COUNTRIES[user.country]}`,
    `Lo que busca: ${user.summary}`,
    user.studies ? `Estudios: ${user.studies}` : "",
    user.first_job === true ? "Experiencia: ninguna, busca su primer trabajo" : user.first_job === false ? "Experiencia: ya ha trabajado" : "",
    user.job_kinds.length ? `Tipo de trabajo: ${user.job_kinds.join(", ")}` : "",
    user.roles.length ? `Cargos: ${user.roles.join(", ")}` : "",
    user.regions.length ? `Regiones: ${user.regions.join(", ")}` : "Regiones: cualquiera",
    user.modalities.length
      ? `Modalidad: ${acceptedModalities(user.modalities).join(", ") === "remoto" ? "solo remoto" : acceptedModalities(user.modalities).join(", ")}`
      : "",
    ...Object.entries(user.modality_regions).map(([m, r]) => `${m === "hibrido" ? "Híbrido" : "Presencial"} solo en: ${r.join(", ")}`),
    user.localities.length ? `Comunas o ciudades donde puede ir a trabajar: ${user.localities.join(", ")}` : "",
    user.min_salary ? `Sueldo mensual mínimo, en moneda local: ${user.min_salary}` : "",
    user.exclude.length ? `No quiere: ${user.exclude.join(", ")}` : "",
  ].filter(Boolean);
  const history = past.map(
    (p) => `- "${p.title}": ${p.useful ? "le sirvió" : "no le sirvió"}${p.feedback ? ` (${p.feedback})` : ""}`,
  );
  const list = jobs.map((j, i) =>
    [
      `### Aviso ${i + 1}`,
      `Cargo: ${j.title}`,
      `Empresa: ${j.company ?? "confidencial"} | Lugar: ${placeOf(j)} | Modalidad: ${j.modality ?? "?"} | Jornada: ${j.job_type ?? "?"} | Sueldo: ${j.salary ?? "no informado"}`,
      j.description.slice(0, 1500),
    ].join("\n"),
  );
  return [
    "Eres el filtro de un servicio que avisa por WhatsApp de ofertas de trabajo en Latinoamérica.",
    "Una persona recibe pocos avisos al día, así que solo debe llegarle uno si de verdad postularía:",
    "el cargo corresponde a su profesión y nivel, y el trabajo no incluye nada de lo que no quiere.",
    "Lo que no quiere vale para el cargo y para las funciones del aviso, aunque lo diga con otras palabras y sea solo",
    "una parte del trabajo: si no quiere atención al público, no sirve un aviso que pide atender clientes, pacientes o usuarios.",
    "Ante la duda, no sirve. Que el aviso no informe sueldo o modalidad no lo descarta, salvo si solo le sirve remoto:",
    "entonces un aviso sin modalidad sirve solo si el trabajo se puede hacer a distancia, y no uno que por sus funciones",
    "es en un lugar (atender en una clínica, tienda o sucursal, operar equipos, trabajo en terreno).",
    "Las regiones son grandes: si nombró comunas o ciudades, un aviso presencial o híbrido sirve si es en una de ellas o en",
    "una vecina, y no si es en otra parte de la región. Si el aviso no dice la comuna o ciudad, no lo descartes por eso, y",
    "a un trabajo remoto el lugar no le importa. Si no nombró comunas ni ciudades, le sirve cualquier lugar de sus regiones.",
    "Si busca su primer trabajo: descarta los avisos que exigen más de un año de experiencia o un cargo de jefatura,",
    "y prefiere los que dicen sin experiencia, práctica, trainee, junior o que capacitan. Que pidan estar estudiando o",
    "ser egresado de su carrera sí sirve. Si pidió práctica, un empleo normal no sirve, y al revés.",
    "",
    "## Persona",
    ...profile,
    ...(history.length ? ["", "## Lo que dijo de avisos anteriores", ...history] : []),
    "",
    "## Avisos candidatos",
    ...list,
    "",
    `Responde solo con JSON: {"avisos":[{"n":1,"sirve":true,"motivo":"una frase corta, sin comillas dobles"}]} con los ${jobs.length} avisos.`,
  ].join("\n");
}

export function parseVerdicts(text: string, count: number): Verdict[] {
  const verdicts: Verdict[] = Array.from({ length: count }, () => ({ ok: false, reason: "" }));
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`El modelo no devolvió JSON: ${text.slice(0, 120)}`);
  const parsed = JSON.parse(text.slice(start, end + 1)) as { avisos?: Array<Record<string, unknown>> };
  for (const a of parsed.avisos ?? []) {
    const i = Number(a.n) - 1;
    if (verdicts[i]) verdicts[i] = { ok: a.sirve === true, reason: String(a.motivo ?? "") };
  }
  return verdicts;
}

/** Una respuesta del modelo a un prompt, por OpenRouter. */
export type Complete = (prompt: string, model: string, timeoutMs?: number) => Promise<string>;

/**
 * Le pregunta a OpenRouter siempre con la clave principal. Si OpenRouter la rechaza (sin saldo, límite de uso, caída:
 * cualquier respuesta de error), reintenta una vez con la de respaldo, dentro del mismo `timeoutMs`. Un tiempo agotado
 * no se reintenta: no queda tiempo, y otra clave no lo arregla.
 */
export function openRouter(primaryKey: string, backupKey: string, send: typeof fetch = fetch): Complete {
  return async (prompt, model, timeoutMs = 60_000) => {
    const deadline = Date.now() + timeoutMs;
    const ask = async (key: string) => {
      const res = await send(`${config.llm.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          // Holgado: los modelos que razonan antes de responder gastan parte de este tope en eso.
          max_tokens: 4000,
          // Sin temperatura fija, los mismos avisos para la misma persona salían aprobados en una corrida y rechazados
          // en la siguiente. El juez tiene que ser repetible.
          temperature: 0,
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
      return { status: res.status, ok: res.ok, body: await res.text() };
    };
    let res = await ask(primaryKey);
    if (!res.ok && backupKey && deadline - Date.now() > 3_000) {
      console.error(`OpenRouter respondió ${res.status} con la clave principal; se reintenta con la de respaldo:`, res.body.slice(0, 200));
      res = await ask(backupKey);
    }
    if (!res.ok) throw new Error(`El modelo respondió ${res.status}: ${res.body.slice(0, 200)}`);
    const content = JSON.parse(res.body).choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content) throw new Error("El modelo respondió sin contenido");
    return content;
  };
}

export const complete: Complete = openRouter(config.llm.apiKey, config.llm.backupApiKey);

/** El juez de un modelo: `ask` le pregunta (por defecto, a OpenRouter). */
export function modelJudge(model: string, ask: Complete = complete): Judge {
  return Object.assign(
    async (user: User, past: PastFeedback[], jobs: Job[], opts: { budgetMs?: number } = {}) => {
      const prompt = buildPrompt(user, past, jobs);
      const deadline = Date.now() + (opts.budgetMs ?? 120_000);
      const attempt = async () => parseVerdicts(await ask(prompt, model, Math.min(60_000, Math.max(1, deadline - Date.now()))), jobs.length);
      try {
        return await attempt();
      } catch (e) {
        // Una respuesta vacía o con JSON mal formado suele salir bien al segundo intento, si queda tiempo para uno.
        if (deadline - Date.now() < 3_000) throw e;
        return await attempt();
      }
    },
    { model },
  );
}

export const llmJudge: Judge = modelJudge(config.llm.model);
