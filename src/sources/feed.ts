import { HttpError } from "./http.ts";
import { regionOfCity } from "./getonboard.ts";
import { COUNTRIES, decodeEntities, localNow, modalityOf, normalize, stripHtml, type Country, type Modality } from "../text.ts";
import type { NewJob, Source } from "./types.ts";

/**
 * Portales que nos entregan sus avisos en un feed XML: el mismo archivo que le dan a Jooble, Indeed, Jobtrack o
 * Talent.com, en una URL que se lee entera cada hora. El portal no tiene que programar nada para nosotros, y agregar
 * uno es una línea aquí. La clave es la fuente (lo que va antes de ":" en el id de sus avisos); `name`, como se
 * muestra en los mensajes; `country`, el país de sus avisos.
 */
export const FEEDS: Record<string, { name: string; url: string; country: Country }> = {};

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
const CITY = ["city", "location.city", "locality", "comuna"];
const PLACE = ["location", "region", "state", "location.state", "location.region", "province"];
const DATE = ["pubdate", "date", "published", "publishdate", "dateposted", "updated"];
const EXPIRE = ["expire", "expirationdate", "expiration", "expires", "validthrough"];
const SALARY = ["salary", "compensation", "salary_text"];
const JOB_TYPE = ["jobtype", "job_type", "employmenttype", "employment_type", "schedule"];
const REMOTE = ["remotetype", "remote", "workplace", "modality"];
const EXPERIENCE = ["experience"];
const EDUCATION = ["education"];

/** Los que traen HTML: aunque venga sin CDATA (XML inválido, pero pasa), es texto del aviso y no elementos. */
const HTML_FIELDS = new Set(DESCRIPTION);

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
const NO_SALARY = /^(0|a convenir|convenir|no especificad[oa]|no informad[oa]|segun (experiencia|mercado))$/;

/**
 * El sueldo, que en un feed es texto libre ("$650.000 líquido", "Entre $600.000 y $750.000"): como línea para el
 * mensaje y, si es al mes y en moneda local, como cifra para el filtro de sueldo mínimo, el tope del rango (como en la
 * BNE). "$5.000 por hora" queda solo como texto: una cifra por hora descartaría el aviso para cualquiera.
 */
export function feedSalary(text: string | null | undefined): { salary: number | null; line: string | null } {
  const t = stripHtml(text ?? "").replace(/\s+/g, " ").replace(/\.$/, "").trim();
  if (!t || NO_SALARY.test(normalize(t))) return { salary: null, line: null };
  const line = `Sueldo: ${t}.`;
  if (NOT_MONTHLY.test(normalize(t))) return { salary: null, line };
  const amounts = (t.match(/\d{1,3}(?:[.,]\d{3})+|\d{4,}/g) ?? []).map((s) => Number(s.replace(/\D/g, ""))).filter((n) => n >= 1000);
  return { salary: amounts.length ? Math.max(...amounts) : null, line };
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
  const { salary, line } = feedSalary(pick(item, SALARY));
  const experience = pick(item, EXPERIENCE);
  const education = pick(item, EDUCATION);
  const description = [
    line,
    experience ? `Experiencia: ${experience.replace(/\.$/, "")}.` : null,
    education ? `Estudios: ${education.replace(/\.$/, "")}.` : null,
    stripHtml(pick(item, DESCRIPTION) ?? ""),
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

async function download(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "application/xml, text/xml, */*" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new HttpError(url, res.status);
  }
  return decodeFeed(new Uint8Array(await res.arrayBuffer()), res.headers.get("content-type"));
}

/**
 * Los avisos nuevos del feed de un portal, hasta `maxNew` por corrida, los más nuevos primero. El feed trae todos los
 * vigentes, así que `listed` cierra lo que dejó de aparecer, y lo que ya pasó su fecha de vencimiento no se guarda. Un
 * feed sin avisos es un error y no cierra nada: lo más probable es que se rompiera, no que el portal quedara vacío.
 */
export function feed(
  key: string,
  { site = FEEDS[key], get = download, maxNew = MAX_NEW }: { site?: (typeof FEEDS)[string]; get?: (url: string) => Promise<string>; maxNew?: number } = {},
): Source {
  if (!site) throw new Error(`no hay un feed "${key}" en FEEDS`);
  return async ({ isKnown }) => {
    const items = parseFeed(await get(site.url));
    if (!items.length) throw new Error(`${site.url} no trajo avisos (¿cambió el formato?)`);
    const today = localNow(site.country).date;
    const fresh: NewJob[] = [];
    const listed = new Set<string>();
    let invalid = 0;
    let expired = 0;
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
      if (!isKnown(job.id)) fresh.push(job);
    }
    // Sin fecha va al final: entre los que sí la traen, del más nuevo al más viejo.
    fresh.sort((a, b) => (b.published_at ?? "").slice(0, 10).localeCompare((a.published_at ?? "").slice(0, 10)));
    const notes = [
      fresh.length > maxNew ? `${fresh.length - maxNew} nuevos quedan para la próxima corrida` : null,
      expired ? `${expired} vencidos` : null,
      elsewhere ? `${elsewhere} de otro país` : null,
    ].filter(Boolean);
    return { jobs: fresh.slice(0, maxNew), pages: 1, invalid, listed: [...listed], ...(notes.length ? { note: notes.join("; ") } : {}) };
  };
}
