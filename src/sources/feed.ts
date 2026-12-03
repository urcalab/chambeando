import { HttpError } from "./http.ts";
import { regionOfCity } from "./getonboard.ts";
import { COUNTRIES, decodeEntities, localNow, MAX_AGE_DAYS, modalityOf, normalize, stripHtml, type Country, type Modality } from "../text.ts";
import type { NewJob, Source } from "./types.ts";

/**
 * Portales que nos entregan sus avisos en un feed XML: el mismo archivo que le dan a Jooble, Indeed, Jobtrack o
 * Talent.com, en una URL que se lee entera cada hora. El portal no tiene que programar nada para nosotros, y agregar
 * uno es una línea aquí. La clave es la fuente (lo que va antes de ":" en el id de sus avisos); `name`, como se
 * muestra en los mensajes; `country`, el país de sus avisos.
 */
export const FEEDS: Record<string, { name: string; url: string; country: Country }> = {
  // Un feed hecho para nosotros desde el 2026-12-03: unos 4.700 avisos, que el portal regenera cada 15 minutos. Acepta
  // 6 lecturas por hora por IP (más es 429), y sus links ya traen utm_source=holachamba.
  trabajodirecto: { name: "TrabajoDirecto", url: "https://trabajodirecto.cl/api/feed-holachamba.php", country: "CL" },
};

/** Avisos nuevos que se guardan por corrida, los más nuevos primero: la primera vez el resto llega en las siguientes. */
export const MAX_NEW = 300;

const UA = "HolaChamba/1.0 (+https://holachamba.com)";

/** Los parámetros con que cada link a un aviso de un feed llega al portal, para que vea cuántos postulantes le mandamos. */
export const UTM = { utm_source: "holachamba", utm_medium: "referral" };

// Los nombres que usa cada formato para lo mismo, en orden de preferencia. Jooble: <job id> con link, name, region,
// pubdate (DD.MM.AAAA), expire y jobtype. Indeed: referencenumber, title, url, city, state, date y expirationdate.
// Un elemento anidado se guarda como "padre.hijo" (<company><name> es "company.name", no el título).
const ID = ["id", "referencenumber", "reference", "jobid", "job_id", "requisitionid", "guid"];
const TITLE = ["name", "title", "position", "jobtitle"];
const URL_ = ["link", "url", "apply_url", "applyurl", "joburl"];
const COMPANY = ["company", "company.name", "companyname", "employer", "employer.name"];
const DESCRIPTION = ["description", "content", "body", "summary"];
const REQUIREMENTS = ["requirements", "qualifications", "requisitos"];
const CITY = ["city", "location.city", "locality", "comuna"];
const PLACE = ["location", "region", "state", "location.state", "location.region", "province"];
const DATE = ["pubdate", "date", "published", "publishdate", "dateposted", "updated"];
const EXPIRE = ["expire", "expirationdate", "expiration", "expires", "validthrough"];
// <salary> con <min>, <max> y <text> (trabajodirecto): el texto es lo que escribió la empresa y las cifras, lo que el
// portal leyó en él, a veces mal ("900.0000" queda en 9 millones). Las cifras solo cuando no viene el texto.
const SALARY = ["salary", "salary.text", "compensation", "salary_text"];
const SALARY_MIN = ["salary.min", "salary_min"];
const SALARY_MAX = ["salary.max", "salary_max"];
const JOB_TYPE = ["jobtype", "job_type", "employmenttype", "employment_type", "schedule"];
const REMOTE = ["remotetype", "remote", "workplace", "modality"];
const EXPERIENCE = ["experience"];
const EDUCATION = ["education"];
const CATEGORY = ["category", "sector"];
/** Si el aviso es parte del cupo para personas con discapacidad que la Ley 21.015 les pide a las empresas. */
const INCLUSION = ["inclusion_law"];

/** Los que traen HTML: aunque venga sin CDATA (XML inválido, pero pasa), es texto del aviso y no elementos. */
const HTML_FIELDS = new Set([...DESCRIPTION, ...REQUIREMENTS]);

/** Los campos de un aviso del feed: nombre del elemento en minúsculas, y sus atributos (el id de Jooble). */
export type FeedItem = Record<string, string>;

const ITEM = /<(job|vacancy|item)(?=[\s>/])([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
const ELEMENT = /<([A-Za-z_][\w.:-]*)(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/\1\s*>)/g;
const ATTR = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/g;

/** El texto de un elemento: lo que va en CDATA tal cual, y lo de afuera con las entidades decodificadas. */
function textOf(inner: string): string {
  let out = "";
  let last = 0;
  for (const m of inner.matchAll(CDATA)) {
    out += decodeEntities(inner.slice(last, m.index)) + m[1];
    last = m.index! + m[0].length;
  }
  return (out + decodeEntities(inner.slice(last))).trim();
}

function fieldsOf(xml: string, out: FeedItem, prefix = ""): FeedItem {
  for (const m of xml.matchAll(ELEMENT)) {
    const name = prefix + m[1]!.toLowerCase().replace(/^.*:/, "");
    const inner = m[2] ?? "";
    if (!HTML_FIELDS.has(name) && /<[A-Za-z_]/.test(inner.replace(CDATA, ""))) fieldsOf(inner, out, `${name}.`);
    else if (!(name in out)) out[name] = textOf(inner);
  }
  return out;
}

/** Los avisos de un feed XML (<job> de Jooble e Indeed, <vacancy>, o <item> de RSS), cada uno con sus campos. */
export function parseFeed(xml: string): FeedItem[] {
  const items: FeedItem[] = [];
  for (const m of xml.matchAll(ITEM)) {
    const item: FeedItem = {};
    for (const a of (m[2] ?? "").matchAll(ATTR)) item[a[1]!.toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? "").trim();
    items.push(fieldsOf(m[3] ?? "", item));
  }
  return items;
}

const pick = (item: FeedItem, names: string[]) => names.map((n) => item[n]?.trim()).find((v) => v) ?? null;

/**
 * Una fecha de un feed como AAAA-MM-DD (con la hora si la trae): "15.03.2026" de Jooble, "15/03/2026", ISO, el
 * formato de correo de Indeed ("Fri, 13 Mar 2026 10:00:00 GMT") o segundos Unix. null si no se entiende.
 */
export function feedDate(s: string | null | undefined): string | null {
  const t = s?.trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t;
  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[ T](\d{2}):(\d{2}))?/.exec(t);
  if (dmy) {
    const day = `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}`;
    return dmy[4] ? `${day} ${dmy[4]}:${dmy[5]}` : day;
  }
  if (/^\d{10}$/.test(t)) return new Date(Number(t) * 1000).toISOString();
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// Sueldos que no son al mes, o no en moneda local: van como texto, pero sin cifra para el filtro de sueldo mínimo.
const NOT_MONTHLY = /\b(horas?|dias?|diari\w*|seman\w*|quincen\w*|turnos?|anual\w*|anos?|usd|us|dolar\w*|eur|euros?)\b/;
// Lo que se escribe para no dar una cifra ("A convenir", "Acorde al mercado", "Consultar"): sin línea de sueldo.
const VAGUE =
  /^((sueldo|renta) )?(a convenir|convenir|a tratar|conversable|consultar|confidencial|honorarios|variable|no especificad[oa]|no informad[oa]|(indicar )?pretensiones|(segun|acorde|de acuerdo|de)( al?)? (experiencia|mercado|banda salarial))\b/;
/**
 * Lo mínimo que puede ser un sueldo al mes en cada país, como un quinto del sueldo mínimo: una cifra menor ("25000",
 * "$3150") es por hora, por día o por pieza aunque no lo diga, y como sueldo descartaría el aviso para cualquiera.
 */
const MONTHLY_FLOOR: Partial<Record<Country, number>> = { CL: 100_000, CO: 300_000, MX: 2_000, PE: 250 };

const money = (n: number, country: Country) => `$${new Intl.NumberFormat(`es-${country}`).format(n)}`;

/**
 * El sueldo, que en un feed es texto libre ("$650.000 líquido", "Entre $600.000 y $750.000"): como línea para el
 * mensaje y, si es al mes y en moneda local, como cifra para el filtro de sueldo mínimo, el tope del rango (como en la
 * BNE). "$5.000 por hora" queda solo como texto: una cifra por hora descartaría el aviso para cualquiera.
 */
export function feedSalary(text: string | null | undefined, country: Country): { salary: number | null; line: string | null } {
  const t = stripHtml(text ?? "").replace(/\s+/g, " ").replace(/\.$/, "").trim();
  const norm = normalize(t);
  // Un número de relleno ("0", "2", "111", "123456") tampoco dice nada.
  const filler = /^\d+$/.test(norm) && (Number(norm) < 1000 || /^(\d)\1+$/.test(norm) || norm.startsWith("1234"));
  if (!norm || filler || (VAGUE.test(norm) && !/[1-9]/.test(norm))) return { salary: null, line: null };
  // Una cifra sola ("600000", "$700.000") se escribe como plata.
  const line = `Sueldo: ${/^\$?\s?\d[\d.,]*$/.test(t) ? money(Number(t.replace(/\D/g, "")), country) : t}.`;
  if (NOT_MONTHLY.test(norm)) return { salary: null, line };
  const amounts = (t.match(/\d{1,3}(?:[.,]\d{3})+|\d{4,}/g) ?? []).map((s) => Number(s.replace(/\D/g, ""))).filter((n) => n >= 1000);
  const top = amounts.length ? Math.max(...amounts) : null;
  return { salary: top && top >= (MONTHLY_FLOOR[country] ?? 0) ? top : null, line };
}

/** El sueldo escrito a partir de las cifras del feed, si no trae el texto: "$600.000" o "$600.000 - $750.000". */
function salaryText(item: FeedItem, country: Country): string | null {
  const [min, max] = [pick(item, SALARY_MIN), pick(item, SALARY_MAX)].map((v) => (v && Number(v) > 0 ? Number(v) : null));
  if (min && max && min !== max) return `${money(min, country)} - ${money(max, country)}`;
  return min || max ? money((max ?? min)!, country) : null;
}

function modalityIn(texts: Array<string | null>): Modality | null {
  for (const t of texts) {
    const m = modalityOf(t) ?? (/\bhybrid\b/.test(normalize(t ?? "")) ? "hibrido" : null);
    if (m) return m;
  }
  return null;
}

/** El link al aviso con los parámetros UTM, o null si no es un link http(s). */
export function withUtm(link: string): string | null {
  try {
    const url = new URL(link);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    for (const [k, v] of Object.entries(UTM)) if (!url.searchParams.has(k)) url.searchParams.set(k, v);
    return url.toString();
  } catch {
    return null;
  }
}

/** El país que dice el aviso (código o nombre), si es uno que conocemos. */
function countryIn(item: FeedItem): Country | null {
  const t = normalize(item.country ?? "");
  if (!t) return null;
  const hit = Object.entries(COUNTRIES).find(([code, name]) => t === code.toLowerCase() || t === normalize(name));
  return (hit?.[0] as Country | undefined) ?? null;
}

export function toJob(key: string, country: Country, item: FeedItem): NewJob | null {
  const title = pick(item, TITLE);
  const link = pick(item, URL_);
  const url = link ? withUtm(link) : null;
  if (!title || !url) return null;
  const sourceId = pick(item, ID) ?? link!;
  // La comuna o ciudad y la región, como "Recoleta, Región Metropolitana"; si una ya contiene a la otra, la más completa.
  const city = pick(item, CITY);
  const place = pick(item, PLACE);
  const location =
    city && place && !normalize(place).includes(normalize(city)) && !normalize(city).includes(normalize(place))
      ? `${city}, ${place}`
      : [city, place].filter(Boolean).sort((a, b) => b!.length - a!.length)[0] ?? null;
  const jobType = pick(item, JOB_TYPE);
  const modality = modalityIn([pick(item, REMOTE), jobType, location]);
  const { salary, line } = feedSalary(pick(item, SALARY) ?? salaryText(item, country), country);
  const experience = pick(item, EXPERIENCE);
  const education = pick(item, EDUCATION);
  const category = pick(item, CATEGORY);
  const requirements = stripHtml(pick(item, REQUIREMENTS) ?? "");
  const description = [
    line,
    category && !/^(otros?|other|varios)$/.test(normalize(category)) ? `Área: ${category.replace(/\.$/, "")}.` : null,
    experience ? `Experiencia: ${experience.replace(/\.$/, "")}.` : null,
    education ? `Estudios: ${education.replace(/\.$/, "")}.` : null,
    /^(true|1|si|yes)$/.test(normalize(pick(item, INCLUSION) ?? "")) ? "Aviso de la Ley de Inclusión, para personas con discapacidad." : null,
    stripHtml(pick(item, DESCRIPTION) ?? ""),
    requirements ? `Requisitos:\n${requirements}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    id: `${key}:${sourceId}`,
    source: key,
    source_id: sourceId,
    country,
    url,
    title: stripHtml(title),
    company: pick(item, COMPANY),
    location,
    // Un aviso remoto sirve en cualquier región.
    region: modality === "remoto" || !location ? null : regionOfCity(country, location),
    modality,
    job_type: jobType,
    salary,
    description,
    published_at: feedDate(pick(item, DATE)),
  };
}

/** Descarga el feed respetando su codificación: los sitios viejos lo escriben en ISO-8859-1 y lo dicen en la declaración. */
export function decodeFeed(bytes: Uint8Array, contentType: string | null): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const label = /encoding\s*=\s*["']([\w.-]+)["']/i.exec(head)?.[1] ?? /charset=([\w.-]+)/i.exec(contentType ?? "")?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** Lo que trajo el feed y su ETag, o null si no cambió desde la lectura con ese ETag (304). */
export type Fetched = { xml: string; etag: string | null } | null;

/** El ETag de la última lectura de cada feed, para pedirlo con If-None-Match. */
const etags = new Map<string, string>();

async function download(url: string, etag?: string): Promise<Fetched> {
  // fetch lo pide comprimido y lo descomprime solo: el de trabajodirecto baja de 9,7 a 2 MB.
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "application/xml, text/xml, */*", ...(etag ? { "if-none-match": etag } : {}) },
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 304) return null;
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new HttpError(url, res.status);
  }
  return { xml: decodeFeed(new Uint8Array(await res.arrayBuffer()), res.headers.get("content-type")), etag: res.headers.get("etag") };
}

/**
 * Los avisos nuevos del feed de un portal, hasta `maxNew` por corrida, los más nuevos primero. El feed trae todos los
 * vigentes, así que `listed` cierra lo que dejó de aparecer; lo que ya pasó su fecha de vencimiento o se publicó hace
 * más de `MAX_AGE_DAYS` (no se le mandaría a nadie) no se guarda. Un feed sin avisos es un error y no cierra nada: lo
 * más probable es que se rompiera, no que el portal quedara vacío.
 */
export function feed(
  key: string,
  { site = FEEDS[key], get = download, maxNew = MAX_NEW }: {
    site?: (typeof FEEDS)[string];
    get?: (url: string, etag?: string) => Promise<Fetched>;
    maxNew?: number;
  } = {},
): Source {
  if (!site) throw new Error(`no hay un feed "${key}" en FEEDS`);
  return async ({ isKnown }) => {
    const got = await get(site.url, etags.get(site.url));
    // No cambió desde la corrida anterior, que no dejó nada pendiente: no hay nada nuevo ni nada que cerrar.
    if (!got) return { jobs: [], pages: 1, invalid: 0, note: "sin cambios" };
    const items = parseFeed(got.xml);
    if (!items.length) throw new Error(`${site.url} no trajo avisos (¿cambió el formato?)`);
    const today = localNow(site.country).date;
    const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - MAX_AGE_DAYS * 86_400_000).toISOString().slice(0, 10);
    const fresh: NewJob[] = [];
    const listed = new Set<string>();
    let invalid = 0;
    let expired = 0;
    let old = 0;
    let elsewhere = 0;
    for (const item of items) {
      const country = countryIn(item);
      if (country && country !== site.country) {
        elsewhere++;
        continue;
      }
      const job = toJob(key, site.country, item);
      if (!job) {
        invalid++;
        continue;
      }
      if (listed.has(job.id)) continue;
      const until = feedDate(pick(item, EXPIRE));
      if (until && until.slice(0, 10) < today) {
        expired++;
        continue;
      }
      listed.add(job.id);
      if (isKnown(job.id)) continue;
      if (/^\d{4}-\d{2}-\d{2}/.test(job.published_at ?? "") && job.published_at!.slice(0, 10) < oldest) {
        old++;
        continue;
      }
      fresh.push(job);
    }
    // Sin fecha va al final: entre los que sí la traen, del más nuevo al más viejo.
    fresh.sort((a, b) => (b.published_at ?? "").slice(0, 10).localeCompare((a.published_at ?? "").slice(0, 10)));
    // Con avisos esperando su turno, la próxima corrida tiene que leerlo entero aunque no haya cambiado.
    if (got.etag && fresh.length <= maxNew) etags.set(site.url, got.etag);
    else etags.delete(site.url);
    const notes = [
      fresh.length > maxNew ? `${fresh.length - maxNew} nuevos quedan para la próxima corrida` : null,
      expired ? `${expired} vencidos` : null,
      old ? `${old} de hace más de ${MAX_AGE_DAYS} días` : null,
      elsewhere ? `${elsewhere} de otro país` : null,
    ].filter(Boolean);
    return { jobs: fresh.slice(0, maxNew), pages: 1, invalid, listed: [...listed], ...(notes.length ? { note: notes.join("; ") } : {}) };
  };
}
