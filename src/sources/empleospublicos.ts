import { z } from "zod";
import { fetchText, sleep } from "./http.ts";
import { decodeEntities, localNow, modalityOf, normalize, regionKey, stripHtml } from "../text.ts";
import type { NewJob, Source } from "./types.ts";

/**
 * Empleos Públicos (empleospublicos.cl), el portal de la Dirección Nacional del Servicio Civil donde los servicios del
 * Estado de Chile publican sus convocatorias: hospitales y servicios de salud, ministerios, servicios regionales. Casi
 * nada de eso está en los otros portales.
 * El listado se lee del JSON que usa su propio buscador (`/apiConvocatorias.ashx`). Su robots.txt solo abre `/pub/` y
 * `/documentos/`, así que ese JSON queda fuera: se lee igual, por decisión del proyecto, con uno o dos pedidos por corrida.
 * Las fichas de cada convocatoria, que es lo que se pide aparte y lo que se le manda a la persona, están en `/pub/`.
 * Las convocatorias abiertas son unas 300 y caben enteras en una página, así que lo que deja de aparecer se cerró.
 * Al servidor de producción el portal le responde 403: los pedidos salen por un proxy, que cambia de IP si una falla.
 * Solo las convocatorias con ficha en el portal: las de "difusión", JUNJI, el SII o la CMF llevan a otros sitios.
 */
const BASE = "https://www.empleospublicos.cl";
const PAGE_SIZE = 500;
const PAGE_PAUSE_MS = 1000;
const DETAIL_PAUSE_MS = 800;
/** Fichas por corrida. La primera vez son nuevas todas las abiertas: el resto llega en la corrida siguiente. */
export const MAX_DETAILS = 150;

/** Las convocatorias abiertas, de la más nueva a la más vieja. */
export function listingUrl(page: number): string {
  return `${BASE}/apiConvocatorias.ashx?page=${page}&pageSize=${PAGE_SIZE}&status=Abierta&sort=recent`;
}

const Listing = z.object({ total: z.number(), data: z.array(z.unknown()) });

/** Una convocatoria del listado, con los nombres de campo normalizados ("Institución / Entidad" -> "institucion entidad"). */
export type Listed = { id: string; url: string; fields: Map<string, string> };

/**
 * El id de una convocatoria por su ficha. Los avisos y los avisos de pizarrón comparten numeración (`i`); los concursos
 * de jefatura y de ingreso a planta llevan la suya. null: la ficha no está en el portal.
 */
export function sourceIdOf(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const i = u.searchParams.get("i");
  if (!/(^|\.)empleospublicos\.cl$/.test(u.hostname) || !u.pathname.startsWith("/pub/") || !i || !/^\d+$/.test(i)) return null;
  const concurso = /^convpostular(jefedpto|ingplanta)$/i.exec(u.searchParams.get("tipo") ?? "");
  return concurso ? `${concurso[1]!.toLowerCase()}-${i}` : i;
}

/** El aviso de pizarrón se muestra dentro de un iframe: se pide la página de adentro. */
export function fichaUrl(url: string): string {
  const u = new URL(url);
  if (u.searchParams.get("tipo") !== "avisopizarronficha") return url;
  return `${BASE}/pub/convocatorias/avisopizarronficha.aspx?i=${u.searchParams.get("i")}`;
}

export function toListed(raw: unknown): Listed | null {
  if (!raw || typeof raw !== "object") return null;
  const fields = new Map<string, string>();
  for (const [k, v] of Object.entries(raw)) {
    if (v !== null && v !== undefined) fields.set(normalize(k), decodeEntities(String(v)).replace(/\s+/g, " ").trim());
  }
  const url = fields.get("url") ?? "";
  const id = sourceIdOf(url);
  return id && fields.get("cargo") ? { id, url, fields } : null;
}

/** "04/12/2026 23:59:00" -> "2026-12-04 23:59", la hora de Chile como la escribe el portal. */
export function portalDate(s: string | undefined): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(s ?? "");
  if (!m) return null;
  const pad = (n: string | undefined) => (n ?? "0").padStart(2, "0");
  return `${m[3]}-${pad(m[2])}-${pad(m[1])} ${pad(m[4])}:${pad(m[5])}`;
}

/** Si ya pasó la fecha de cierre, en la hora de Chile. Sin fecha de cierre, sigue abierta. */
export function isClosed(listed: Listed, at: Date): boolean {
  const closes = portalDate(listed.fields.get("fecha cierre convocatoria"));
  if (!closes) return false;
  const chile = localNow("CL", at);
  return closes <= `${chile.date} ${String(chile.hour).padStart(2, "0")}:00`;
}

/**
 * La jornada, si el cargo dice sus horas y son una sola cosa: "(44 horas)" es jornada completa, "22 hrs" tiempo
 * parcial. "22-33-44hrs" ofrece varias y no se sabe.
 */
export function jornadaOf(title: string): string | null {
  const hours = [...normalize(title).matchAll(/\b((?:\d{1,2} )*\d{1,2}) ?(?:horas|hrs|hr|hs)\b/g)].flatMap((m) => m[1]!.split(" ").map(Number));
  if (!hours.length) return null;
  if (Math.min(...hours) >= 40) return "Jornada completa";
  if (Math.max(...hours) <= 33) return `Tiempo parcial (${hours.join(", ")} horas)`;
  return null;
}

/** Las secciones de una ficha, por sus títulos (h1 a h4). */
export function fichaSections(html: string): Array<{ title: string; text: string }> {
  const clean = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "").replace(/ /g, " ").replace(/\r\n?/g, "\n");
  return clean.split(/<h[1-4]\b[^>]*>/i).slice(1).map((part) => {
    const end = Math.max(0, part.search(/<\/h[1-4]>/i));
    return { title: stripHtml(part.slice(0, end)).replace(/\s+/g, " "), text: stripHtml(part.slice(end)) };
  });
}

/**
 * Las secciones que dicen de qué es el cargo y qué pide, en este orden: el juez lee los primeros 1500 caracteres y el
 * embedding los primeros 1200, así que lo que exige (título, años de experiencia) va antes que las funciones. El resto
 * de la ficha es igual en todas: requisitos de la ley, etapas, documentos y declaraciones.
 */
const SECTIONS = [
  /^objetivo/, /^formacion/, /^experiencia/, /^especializacion/, /^requisitos (generales )?especificos/,
  /^perfil del cargo/, /^requisitos y permanencia/, /^funciones/, /^condiciones$/,
];
const SECTION_CHARS = 500;

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, "")}…`);

export function describe(html: string): string {
  const picked = fichaSections(html)
    .map((s) => ({ ...s, rank: SECTIONS.findIndex((re) => re.test(normalize(s.title).replace(/^[ivx]+ /, ""))) }))
    .filter((s) => s.rank >= 0 && s.text);
  return picked
    .sort((a, b) => a.rank - b.rank)
    .map((s) => `${s.title.replace(/^[IVX]+\.\s*/, "")}:\n${clip(s.text, SECTION_CHARS)}`)
    .join("\n\n");
}

const money = (n: number) => `$${n.toLocaleString("es-CL")}`;

/** La renta bruta mensual ("740559,00"). El portal pone 0 o 1 cuando no la informa. */
export function salaryOf(text: string | undefined): number | null {
  const n = Number((text ?? "").replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) && n >= 100_000 ? Math.round(n) : null;
}

export function toJob(listed: Listed, fichaHtml: string): NewJob {
  const f = (k: string) => listed.fields.get(k) || null;
  const title = f("cargo")!;
  const city = f("ciudad");
  const regionName = f("region");
  const location = [city, regionName].filter(Boolean).join(", ") || null;
  const salary = salaryOf(f("renta bruta") ?? undefined);
  const vacancy = f("tipo de vacante");
  const closes = portalDate(f("fecha cierre convocatoria") ?? undefined);
  const area = f("area de trabajo");
  const facts = [vacancy, f("cargo profesional"), area && !/^area para cumplir/i.test(normalize(area)) ? area : null].filter(Boolean).join(" · ");
  const header = [
    salary ? `Sueldo bruto: ${money(salary)}.` : null,
    [facts && `${facts}.`, closes && `Postulación hasta el ${closes.slice(8, 10)}/${closes.slice(5, 7)}/${closes.slice(0, 4)} a las ${closes.slice(11)}.`,
      /^true$/i.test(f("esprimerempleo") ?? "") ? "No pide experiencia." : null].filter(Boolean).join(" "),
  ].filter(Boolean).join("\n");
  return {
    id: `empleospublicos:${listed.id}`,
    source: "empleospublicos",
    source_id: listed.id,
    country: "CL",
    url: listed.url,
    title,
    // "Servicio de Salud Coquimbo / Hospital de Ovalle"; sin la segunda parte queda una barra al final.
    company: f("institucion entidad")?.replace(/[\s/]+$/, "") || null,
    location,
    // "Varias Regiones" no es una región: queda sin región, como un aviso que no la dice.
    region: regionKey(regionName),
    modality: modalityOf(title),
    job_type: [vacancy, jornadaOf(title)].filter(Boolean).join(", ") || null,
    salary,
    // La renta va al comienzo, como "Sueldo bruto", porque es bruta y los demás portales suelen decir la líquida.
    description: [header, describe(fichaHtml)].filter(Boolean).join("\n\n"),
    published_at: portalDate(f("fecha inicio") ?? undefined)?.slice(0, 10) ?? null,
  };
}

/**
 * Recorre el listado de convocatorias abiertas y trae la ficha de las que no conocemos, hasta `maxDetails` por corrida.
 * Con el listado entero, `listed` dice cuáles siguen abiertas: las demás se cerraron y no se ofrecen más.
 */
/** El listado viene como JSON; una página de error o de bloqueo, no. */
function parseJson(url: string, body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${url} no devolvió JSON (¿bloqueo del portal?): ${body.slice(0, 120)}`);
  }
}

export function empleospublicos({
  proxyUrl,
  getJson = async (url: string) => parseJson(url, await fetchText(url, proxyUrl)),
  getHtml = (url: string) => fetchText(url, proxyUrl),
  now = () => new Date(),
  pause = sleep,
  maxDetails = MAX_DETAILS,
}: {
  /** Proxy HTTP(S) de salida. Sin él, conexión directa. */
  proxyUrl?: string;
  getJson?: (url: string) => Promise<unknown>;
  getHtml?: (url: string) => Promise<string>;
  now?: () => Date;
  pause?: (ms: number) => Promise<unknown>;
  maxDetails?: number;
} = {}): Source {
  return async ({ maxPages, isKnown }) => {
    const raw: unknown[] = [];
    let total = 0;
    let pages = 0;
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await pause(PAGE_PAUSE_MS);
      const body = Listing.parse(await getJson(listingUrl(page)));
      pages++;
      total = body.total;
      raw.push(...body.data);
      if (!body.data.length || raw.length >= total) break;
    }
    // Siempre hay cientos abiertas: un listado vacío es un cambio de la API, y tomarlo como entero cerraría todo.
    if (!raw.length) throw new Error(`${listingUrl(1)} no trae convocatorias (¿cambio de la API?)`);
    const at = now();
    const open = raw.map(toListed).filter((l): l is Listed => l !== null && !isClosed(l, at));
    const jobs: NewJob[] = [];
    const seen = new Set<string>();
    let invalid = 0;
    let details = 0;
    for (const item of open) {
      const id = `empleospublicos:${item.id}`;
      if (seen.has(id) || isKnown(id)) continue;
      seen.add(id);
      if (details >= maxDetails) continue;
      details++;
      // Una ficha que no responde se reintenta en la corrida siguiente; una que responde sin las secciones de siempre
      // se guarda con lo que dice el listado.
      const html = await getHtml(fichaUrl(item.url)).catch(() => null);
      if (html === null) invalid++;
      else jobs.push(toJob(item, html));
      await pause(DETAIL_PAUSE_MS);
    }
    const complete = raw.length >= total;
    const capped = seen.size > details;
    const note = `${open.length} abiertas con ficha en el portal, de ${total}` +
      (capped ? `; tope de ${maxDetails} fichas, ${seen.size - details} quedan para la próxima corrida` : "") +
      (complete ? "" : `; listado incompleto (${raw.length} de ${total})`);
    return { jobs, pages, invalid, note, ...(complete ? { listed: open.map((l) => `empleospublicos:${l.id}`) } : {}) };
  };
}
