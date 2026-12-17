import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { getUser, now, pauseUser, resumeUser, rowToUser, type Job, type User } from "./db.ts";
import { passesFilters } from "./match.ts";
import { chatSub, chatToken } from "./identity.ts";
import { COUNTRIES, enabledSql, isAppKey, isEnabled, localNow, normalizePhone, publishedAgo } from "./text.ts";
import { jobLink, linkToken } from "./feedback.ts";
import { newAppLink } from "./links.ts";
import { defaultPush, devicesOf, forgetDevice, type Device, type PushMessage, type PushSender } from "./push.ts";
import { FEEDS } from "./sources/feed.ts";

/** Separador de miles de cada país: $650.000 en Chile y Colombia, $650,000 en México y Perú. */
const LOCALE: Record<string, string> = { CL: "es-CL", CO: "es-CO", MX: "es-MX", PE: "es-PE" };
const money = (n: number, country?: string) => `$${n.toLocaleString((country && LOCALE[country]) || "es-419")}`;

const MODALITY_LABEL: Record<string, string | null> = { presencial: null, hibrido: "híbrido", remoto: "remoto" };

/** El nombre de cada portal, como se muestra. Get on Board pide aparecer como fuente de sus avisos. */
export const PORTALS: Record<string, string> = {
  computrabajo: "Computrabajo", laborum: "Laborum", bumeran: "Bumeran", multitrabajos: "Multitrabajos",
  konzerta: "Konzerta", trabajando: "Trabajando", getonboard: "Get on Board", bne: "la Bolsa Nacional de Empleo",
  magneto: "Magneto", chiletrabajos: "Chiletrabajos", empleospublicos: "Empleos Públicos",
  ...Object.fromEntries(Object.entries(FEEDS).map(([key, f]) => [key, f.name])),
};

/**
 * El sueldo como se le muestra a la persona, en el mensaje y en las herramientas del agente. Un sueldo que no es una
 * sola cifra en moneda local viene como primera línea de la descripción y manda: un rango (la BNE y Magneto, que dejan
 * el tope en `salary` para el filtro) o un sueldo en dólares (Get on Board).
 */
export function salaryLine(j: Pick<Job, "salary" | "description"> & { country?: string }): string | null {
  const line = /^Sueldo(?: bruto)?: [^\n]+/.exec(j.description ?? "")?.[0];
  return line ?? (j.salary ? `Sueldo: ${money(j.salary, j.country)}` : null);
}

export function formatJob(j: Job, link: string, n?: number, ago?: string | null): string {
  const place = [j.company, j.location, MODALITY_LABEL[j.modality ?? "presencial"]].filter(Boolean).join(" · ");
  const portal = PORTALS[j.source];
  const salary = salaryLine(j);
  return [
    `${n ? `${n}. ` : ""}*${j.title}*`,
    place,
    salary,
    ago || portal ? ["Publicado", ago, portal && `en ${portal}`].filter(Boolean).join(" ") : null,
    link,
  ]
    .filter(Boolean)
    .join("\n");
}

/** `more`: los avisos pendientes que no caben en este mensaje; se ofrecen para que los pida. */
export function formatMessage(jobs: Job[], phone: string, more = 0): string {
  const head = jobs.length === 1 ? "Encontré un aviso nuevo para ti:" : `Encontré ${jobs.length} avisos nuevos para ti:`;
  return [
    head,
    ...jobs.map((j, i) => formatJob(j, jobLink(phone, j), i + 1, publishedAgo(j.published_at, j.country))),
    more > 0 ? `Tengo ${more} ${more === 1 ? "aviso más" : "avisos más"} para ti: pídemelos cuando quieras.` : null,
    "¿Te sirve alguno? Respóndeme con el número, o dime cuál no y por qué, y afino la búsqueda.",
  ].filter(Boolean).join("\n\n");
}

/**
 * Los parámetros de la plantilla de avisos nuevos. `nuevos_avisos_v2` dice "Revisé los portales y tengo {{1}} para
 * ti: {{2}}. ¿Te muestro?", con "un aviso nuevo" o "3 avisos nuevos" y el cargo del primero, "y 2 más" si hay más.
 * La anterior, `nuevos_avisos`, dice "Encontré avisos de trabajo nuevos para ti: {{1}}. El más cercano a lo que
 * buscas: {{2}}.", y el total suelto se leía como el número de un aviso ("para ti: 6. El más cercano…").
 */
export function templateParams(name: string, total: number, title: string): string[] {
  if (name === "nuevos_avisos") return [String(total), templateTitle(title)];
  const first = templateTitle(title, 70);
  return total === 1 ? ["un aviso nuevo", first] : [`${total} avisos nuevos`, `${first} y ${total - 1} más`];
}

/**
 * El cargo como va en la plantilla, que le pone un punto después. Un cargo largo se corta donde termina una parte
 * ("Software Engineer Full Stack (.NET Core / React)" y no "… para empresa Retail en Las Con") o, si no hay, en una
 * palabra entera. Sin puntuación al final, para que no quede "Jr..".
 */
export function templateTitle(title: string, max = 80): string {
  const clean = (s: string) => s.replace(/[\s.,;:\-–|/]+$/u, "");
  const t = title.replace(/\s+/g, " ").trim();
  if (t.length <= max) return clean(t);
  const head = t.slice(0, max + 1);
  const balanced = (s: string) => (s.match(/\(/g)?.length ?? 0) === (s.match(/\)/g)?.length ?? 0);
  const part = [" - ", " – ", " | ", " (", " para ", " en "]
    .map((sep) => head.lastIndexOf(sep))
    .filter((i) => i >= 20 && balanced(t.slice(0, i)))
    .sort((a, b) => b - a)[0];
  if (part !== undefined) return clean(t.slice(0, part));
  return `${clean(head.slice(0, head.lastIndexOf(" ")))}…`;
}

export type SendResult = "sent" | "template" | "failed";

/**
 * Manda un mensaje por la API de servidor de Vatio. `template` solo se usa si la ventana de 24 h está cerrada. Con
 * `channel: "app"`, Vatio lo escribe como un mensaje de Chamba en la conversación de la persona en la app, sin
 * WhatsApp (y sin costo), y la nombra `user`, el `sub` de su token del chat (ver `appRecipient`): en la última
 * conversación si alguien escribió ahí en las últimas 8 horas, si no en una nueva.
 */
export type Sender = (msg: {
  to: string;
  text: string;
  key: string;
  channel?: "app";
  user?: string;
  identity?: string;
  template?: { name: string; language: string; params: string[]; buttons?: Array<{ index: number; params: string[] }> };
}) => Promise<{ status: number; id?: number; mode?: string; code?: string; message?: string }>;

/** Lo que responde Vatio cuando la persona no tiene una conversación en la app a la que escribirle. */
export const NO_APP_CHAT = "no_app_chat";

/** Si la persona ya respondió al mensaje que mandamos con ese id en Vatio. */
export type Replied = (messageId: number) => Promise<boolean>;

const vatioUrl = (path: string) => `${config.vatio.baseUrl}/api/server/v1/${config.vatio.workspace}${path}`;

const VATIO_MESSAGES_PER_MINUTE = 55;
let nextMessageAt = 0;

async function messageSlot() {
  const t = Date.now();
  const at = Math.max(t, nextMessageAt);
  nextMessageAt = at + 60_000 / VATIO_MESSAGES_PER_MINUTE;
  if (at > t) await new Promise((ok) => setTimeout(ok, at - t));
}

export const vatioSender: Sender = async (msg) => {
  for (let attempt = 1; ; attempt++) {
    await messageSlot();
    const res = await postMessage(msg);
    if (res.status !== 429 || attempt === 3) return res;
    await new Promise((ok) => setTimeout(ok, (res.retryAfter ?? 10) * 1000));
  }
};

// POST /messages manda nuestro texto tal cual (con los links exactos) o, con la ventana de 24 h cerrada, la plantilla.
// Vatio ya no acepta `brief` aquí; el agente ve el mensaje en la conversación y responde con ese contexto.
async function postMessage({ to, text, key, channel, user, identity, template }: Parameters<Sender>[0]) {
  const res = await fetch(vatioUrl("/messages"), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.vatio.serverKey}`,
      "idempotency-key": key,
    },
    body: JSON.stringify(
      channel === "app"
        ? { to: { user }, channel, text, ...(identity ? { identity } : {}) }
        : { to, text, ...(template ? { template } : {}) },
    ),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as any;
  const retryAfter = Number(res.headers.get("retry-after")) || undefined;
  return { status: res.status, id: body.id, mode: body.mode, code: body.error?.code, message: body.error?.message, retryAfter };
}

// Vatio marca `replied_at` en el mensaje cuando la persona contesta, sea lo que sea que escriba.
export const vatioReplied: Replied = async (id) => {
  const res = await fetch(vatioUrl(`/messages/${id}`), {
    headers: { authorization: `Bearer ${config.vatio.serverKey}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Vatio ${res.status} al leer el mensaje ${id}`);
  return Boolean(((await res.json()) as { replied_at?: string | null }).replied_at);
};

export function appRecipient(phone: string, identityKey = config.app.identityKey, at = new Date()) {
  return {
    channel: "app" as const,
    user: chatSub(phone),
    ...(identityKey ? { identity: chatToken(phone, null, identityKey, at.getTime()).token } : {}),
  };
}

/** Lo que dice el mensaje que avisa la pausa, y la plantilla aprobada con el mismo texto. */
export const PAUSE_TEXT =
  "Como no he sabido de ti en los últimos días, dejé en pausa tu búsqueda para no llenarte de mensajes. Cuando quieras que siga buscando, respóndeme y la retomo.";

/** El aviso a quien queda en la lista de espera porque su país se cerró; la plantilla `countryPauseTemplate` dice lo mismo. */
export const countryPauseText = (country: string) =>
  `Por ahora no estoy buscando avisos en ${country}, así que dejé en pausa tu búsqueda. Tu perfil queda guardado y te escribo apenas volvamos a abrir allá.`;

/**
 * - `app`: Chamba le escribió los avisos en el chat de la app (y le llegó una notificación, si las tiene activadas).
 * - `push`: todavía no tiene una conversación en la app; le llegó solo la notificación, que abre los avisos.
 * - `held`: tiene la app sin conversación ni notificaciones, o no la tiene y los avisos por WhatsApp están apagados (o
 *   ya se le invitó a la app); los suyos esperan a que escriba o la baje.
 * - `invited`: no tiene la app y, en vez de avisos, Chamba le mandó por WhatsApp el link para bajarla (`APP_INVITES`).
 */
export type NotifyResult = Record<SendResult | "app" | "push" | "held" | "invited" | "waiting" | "paused" | "resumed", number> & { errors: string[] };

/**
 * Manda a cada persona sus avisos pendientes.
 * - Con la app: Chamba se los escribe en el chat de la app, como por WhatsApp (tres por mensaje y el resto se
 *   ofrece), con una notificación que abre el chat. Es gratis, así que no cuenta mensajes sin respuesta ni pausa a
 *   nadie; el horario y uno al día valen igual. Ver `appTo`.
 * - Sin la app, por WhatsApp, mientras `whatsappAlerts` esté encendido:
 * - Ventana abierta: van como texto y quedan `sent`.
 * - Ventana cerrada: va la plantilla; los avisos siguen `pending` hasta que la persona responde y el agente los
 *   entrega con `avisos_pendientes`.
 * Cuándo se le puede escribir lo decide `canMessageNow`. Antes de cada mensaje se le pregunta a Vatio si respondió el
 * anterior: así se cuentan los mensajes seguidos sin respuesta, y con `maxUnanswered` de ellos, en vez del siguiente
 * sale el aviso de la pausa. Quien responde a ese aviso vuelve (`resumeReplied`).
 */
export async function notifyAll(
  db: DatabaseSync,
  send: Sender,
  opts: {
    at?: Date;
    ignoreSchedule?: boolean;
    replied?: Replied;
    push?: PushSender | null;
    whatsapp?: boolean;
    identityKey?: string;
    invites?: boolean;
  } = {},
): Promise<NotifyResult> {
  const out: NotifyResult = { sent: 0, template: 0, app: 0, push: 0, held: 0, invited: 0, failed: 0, waiting: 0, paused: 0, resumed: 0, errors: [] };
  const invites = opts.invites ?? config.appInvites;
  const replied = opts.replied ?? vatioReplied;
  const push = opts.push === undefined ? defaultPush : opts.push;
  const whatsapp = opts.whatsapp ?? config.whatsappAlerts;
  out.resumed = await resumeReplied(db, replied, out.errors, opts.at);
  const phones = db
    .prepare(
      `SELECT DISTINCT d.phone FROM deliveries d JOIN users u ON u.phone = d.phone
       WHERE d.status = 'pending' AND u.active = 1 AND u.country IN (${enabledSql()})`,
    )
    .all() as Array<{ phone: string }>;
  for (const { phone } of phones) {
    const user = rowToUser(db.prepare("SELECT * FROM users WHERE phone = ?").get(phone) as any);
    // Quien tiene la app (una sesión abierta) nunca recibe avisos por WhatsApp: le llegan en el chat de la app.
    const hasApp = Boolean(db.prepare("SELECT 1 FROM app_sessions WHERE phone = ? LIMIT 1").get(phone));
    if (hasApp) {
      // En la app no se sabe si "respondió": otro el mismo día, no.
      if (!opts.ignoreSchedule && canMessageNow(user, opts.at) !== true) {
        out.waiting++;
        continue;
      }
      // Solo los dispositivos de una plataforma con push configurado.
      const devices = push ? devicesOf(db, phone).filter((d) => !push.platforms || push.platforms.has(d.platform ?? "")) : [];
      try {
        const result = await appTo(db, user, send, devices, push, out.errors, opts.at, opts.identityKey ?? config.app.identityKey);
        if (result) out[result]++;
      } catch (e) {
        out.failed++;
        out.errors.push((e as Error).message);
      }
      continue;
    }
    // Sin la app, por WhatsApp; nunca a la cuenta de revisión de las tiendas, que no es un número de verdad, ni a quien
    // empezó en la app sin número y ya no tiene sesión.
    if ((!whatsapp && !invites) || isAppKey(phone) || phone === normalizePhone(config.app.demoPhone)) {
      out.held++;
      continue;
    }
    // Con las apps en las tiendas, en vez de avisos va la invitación a la app, y los avisos lo esperan ahí.
    if (invites) {
      if (!inviteDue(db, phone, opts.at)) {
        out.held++;
        continue;
      }
      if (!opts.ignoreSchedule && canMessageNow(user, opts.at) !== true) {
        out.waiting++;
        continue;
      }
      try {
        const result = await inviteTo(db, user, send, opts.at);
        if (result) out[result]++;
      } catch (e) {
        out.failed++;
        out.errors.push((e as Error).message);
      }
      continue;
    }
    const can = opts.ignoreSchedule || canMessageNow(user, opts.at);
    if (can === false) {
      out.waiting++;
      continue;
    }
    // Si respondió el último mensaje automático. Sin su id (uno de antes de guardarlo), no; si Vatio falla, no se sabe.
    const answered = user.last_message_id === null ? false : await repliedTo(user.last_message_id, replied, out.errors);
    if (can === "if_replied" && answered !== true) {
      out.waiting++;
      continue;
    }
    // Mensajes seguidos sin respuesta: el último cuenta si no lo respondió. Si no se sabe, la cuenta queda como estaba.
    const unanswered = answered === true ? 0 : user.unanswered;
    if (answered === false && unanswered >= config.maxUnanswered) {
      try {
        await sendPauseNotice(db, user, send, opts.at);
      } catch (e) {
        out.errors.push((e as Error).message);
      }
      // La pausa vale aunque el aviso no haya salido: seguir escribiéndole a quien no responde es peor. Si al avisarle
      // resultó que se dio de baja en WhatsApp, queda así.
      if (getUser(db, phone)?.active) {
        pauseUser(db, phone, "sin_respuesta");
        out.paused++;
      }
      continue;
    }
    const jobs = freshPending(db, user, config.maxJobsPerMessage * 3).slice(0, config.maxJobsPerMessage);
    if (!jobs.length) continue;
    try {
      const result = await sendTo(db, user, jobs, send, opts.at);
      out[result]++;
      if (result !== "failed") {
        db.prepare("UPDATE users SET unanswered = ? WHERE phone = ?").run(answered === null ? unanswered : unanswered + 1, phone);
      }
    } catch (e) {
      out.failed++;
      out.errors.push((e as Error).message);
    }
  }
  return out;
}

/** Cuántas veces se invita a bajar la app, y cuántos días después de la anterior va la siguiente. */
export const APP_INVITES = 2;
export const APP_INVITE_AGAIN_DAYS = 7;

/** Si a esta persona le toca la invitación a la app: nunca se le mandó, o la anterior fue hace una semana y no entró. */
function inviteDue(db: DatabaseSync, phone: string, at = new Date()): boolean {
  const row = db.prepare("SELECT app_invites AS n, app_invited_at AS last FROM users WHERE phone = ?").get(phone) as { n: number; last: string | null };
  if (row.n === 0) return true;
  return row.n < APP_INVITES && row.last !== null && at.getTime() - Date.parse(row.last) >= APP_INVITE_AGAIN_DAYS * 86_400_000;
}

/** La invitación con la ventana de 24 h abierta, como texto: los mismos dichos de la plantilla, con el link a la vista. */
export function inviteText(count: string, link: string): string {
  return (
    `¡Encontré ${count} para ti! 🙌 Te los dejé en la app de Chamba, que ya está para iPhone y Android. Bájala con ` +
    `este link para verlos: entras con tu búsqueda ya cargada, sin escribir nada.\n\n${link}\n\nSirve una vez y por una semana.`
  );
}

/**
 * En vez de avisos por WhatsApp, Chamba le manda el link de un solo uso para entrar a la app (si no la tiene, lo lleva
 * a la tienda), con cuántos avisos tiene esperando: como texto con la ventana abierta, o la plantilla `inviteTemplate`.
 * Los avisos quedan pendientes y aparecen en la app al entrar. null si no tiene avisos nuevos.
 */
async function inviteTo(db: DatabaseSync, user: User, send: Sender, at = new Date()): Promise<"invited" | "failed" | null> {
  if (!freshPending(db, user, config.maxJobsPerMessage).length) return null;
  const total = (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(user.phone) as { n: number }).n;
  const count = total === 1 ? "un aviso nuevo" : `${total} avisos nuevos`;
  const { link } = newAppLink(db, user.phone, at.getTime());
  const token = link.slice(link.lastIndexOf("/a/") + 3);
  // Cada invitación lleva un link nuevo: la clave es por link, para que un reintento no choque con el texto anterior.
  const key = createHash("sha256").update(`${user.phone}|invita|${token}`).digest("hex").slice(0, 32);
  let res = await send({ to: user.phone, text: inviteText(count, link), key });
  if (res.code === "outside_window") {
    res = await send({
      to: user.phone,
      text: inviteText(count, link),
      key: `${key}-t`,
      template: { name: config.vatio.inviteTemplate, language: "es", params: [count], buttons: [{ index: 0, params: [token] }] },
    });
  }
  if (res.status !== 200 && res.status !== 202) {
    if (res.code === "opted_out") {
      pauseUser(db, user.phone, "baja");
      return "failed";
    }
    throw new Error(`Vatio ${res.status} ${res.code ?? ""} al invitar a la app: ${res.message ?? ""}`);
  }
  db.prepare(
    "UPDATE users SET app_invites = app_invites + 1, app_invited_at = ?, last_notified_at = ?, last_message_id = ? WHERE phone = ?",
  ).run(at.toISOString(), at.toISOString(), res.id ?? null, user.phone);
  return "invited";
}

/** El aviso de la mudanza con la ventana de 24 h abierta, como texto: lo que dice la plantilla, con el link a la vista. */
export function moveText(link: string): string {
  return (
    "Ahora Chamba es una app para iPhone y Android, y por WhatsApp ya no te busco avisos. En la app conversamos " +
    "igual que aquí y te aviso apenas aparece algo para ti. Entra con este link: tu búsqueda ya está cargada.\n\n" +
    `${link}\n\nSirve una vez y por una semana.`
  );
}

/**
 * La mudanza a la app (`APP_ONLY`): el aviso, una sola vez, a quienes hablaban con Chamba por WhatsApp, de que ahora
 * está solo en la app, con su link para entrar con la búsqueda cargada. Les llega a todos los que no tienen la app y
 * no recibieron ya una invitación (`app_invites`), activos o en pausa, salvo a quien se dio de baja en WhatsApp. Cuenta
 * como su primera invitación: si después le esperan avisos, a la semana le llega la segunda y última (`inviteTo`). Con
 * `dryRun` solo dice a cuántos les llegaría. Se corre a mano (`node src/cli.ts mudanza`) el día que las dos apps están
 * en las tiendas.
 */
export async function moveToApp(
  db: DatabaseSync,
  send: Sender,
  opts: { dryRun?: boolean; at?: Date; appOnly?: boolean; paused?: boolean } = {},
): Promise<{ to: number; sent: number; failed: number; errors: string[] }> {
  const at = opts.at ?? new Date();
  const demo = normalizePhone(config.app.demoPhone);
  const users = (
    db
      .prepare(
        `SELECT * FROM users u WHERE u.app_invites = 0 AND (u.paused_reason IS NULL OR u.paused_reason != 'baja')
         AND NOT EXISTS (SELECT 1 FROM app_sessions s WHERE s.phone = u.phone)`,
      )
      .all() as any[]
  )
    .map(rowToUser)
    .filter((u) => !isAppKey(u.phone) && u.phone !== demo);
  const out = { to: users.length, sent: 0, failed: 0, errors: [] as string[] };
  if (opts.dryRun) return out;
  if (opts.paused ?? config.whatsappPaused) throw new Error("WhatsApp está en pausa (WHATSAPP_PAUSA): no se le escribe a nadie por ahí.");
  if (!(opts.appOnly ?? config.appOnly)) throw new Error("Primero APP_ONLY=true: si no, quien responda por WhatsApp sigue conversando ahí.");
  for (const user of users) {
    const { link } = newAppLink(db, user.phone, at.getTime());
    const token = link.slice(link.lastIndexOf("/a/") + 3);
    // Una clave por persona: si se corre de nuevo, Vatio no le manda el aviso dos veces.
    const key = createHash("sha256").update(`${user.phone}|mudanza`).digest("hex").slice(0, 32);
    try {
      let res = await send({ to: user.phone, text: moveText(link), key });
      if (res.code === "outside_window") {
        res = await send({
          to: user.phone,
          text: moveText(link),
          key: `${key}-t`,
          template: { name: config.vatio.moveTemplate, language: "es", params: [], buttons: [{ index: 0, params: [token] }] },
        });
      }
      if (res.status !== 200 && res.status !== 202) {
        if (res.code === "opted_out") pauseUser(db, user.phone, "baja");
        throw new Error(`Vatio ${res.status} ${res.code ?? ""} al avisar la mudanza: ${res.message ?? ""}`);
      }
      db.prepare("UPDATE users SET app_invites = app_invites + 1, app_invited_at = ?, last_notified_at = ?, last_message_id = ? WHERE phone = ?").run(
        at.toISOString(),
        at.toISOString(),
        res.id ?? null,
        user.phone,
      );
      out.sent++;
    } catch (e) {
      out.failed++;
      out.errors.push((e as Error).message);
    }
  }
  return out;
}

/** El anuncio del App Store en la plantilla `iphoneTemplate`, que lleva el link en su botón. */
export const IPHONE_TEMPLATE_BODY =
  "¡Por fin! 🎉 Chamba ya está en el App Store, así que ahora también me puedes llevar en tu iPhone (y en Android, " +
  "como siempre).\n\nEn la app conversamos igual que aquí y te aviso con una notificación apenas aparece un trabajo " +
  "para ti. Toca el botón para bajarla: entras con tu búsqueda ya cargada, sin empezar de cero 🙌";

/** El anuncio con la ventana de 24 h abierta, como texto: lo mismo que la plantilla, con el link a la vista. */
export function iphoneText(link: string): string {
  return (
    IPHONE_TEMPLATE_BODY.replace("Toca el botón para bajarla: entras", "Bájala con este link y entras") +
    `\n\n${link}\n\nSirve una vez y por una semana.`
  );
}

export type IphoneAnnouncement = {
  /** A quiénes les toca ahora: en el horario de envío de su país. */
  to: number;
  /** Les toca, pero en su país es muy temprano o muy tarde: les llega en una corrida posterior. */
  later: number;
  /** Hablaron por WhatsApp desde un país que todavía no está abierto: no les llega. */
  other_countries: number;
  sent: number;
  failed: number;
  errors: string[];
  /** De todas las corridas: a cuántos les llegó el anuncio y cuántos de ellos ya entraron a la app. */
  announced: number;
  joined: number;
};

/**
 * El anuncio de que Chamba ya está en el App Store (desde el 2026-12-11): una vez, por WhatsApp, a quienes hablaron
 * con Chamba ahí y todavía no entraron a la app (sin sesión en `app_sessions`), en un país abierto, activos o en pausa,
 * salvo quien se dio de baja. Las invitaciones y la mudanza de antes ofrecían solo Android, así que también les llega a
 * quienes ya recibieron una. Lleva su link de un solo uso, para entrar con su búsqueda cargada. Sale aunque WhatsApp
 * esté en pausa (`WHATSAPP_PAUSA`): es un envío a mano y de una vez, y a quien responda el agente le contesta el
 * traspaso a la app. Solo en el horario de envío de su país (`sendHours`): a quien queda fuera le llega si se corre de
 * nuevo más tarde. Cada envío queda en `user_events` (anuncio, iphone), que evita repetirlo y mide cuántos entran. Se
 * corre a mano: `node src/cli.ts iphone` solo cuenta; con `--enviar`, manda.
 */
export async function announceIphone(db: DatabaseSync, send: Sender, opts: { dryRun?: boolean; at?: Date } = {}): Promise<IphoneAnnouncement> {
  const at = opts.at ?? new Date();
  const demo = normalizePhone(config.app.demoPhone);
  const candidates = (
    db
      .prepare(
        `SELECT * FROM users u WHERE (u.paused_reason IS NULL OR u.paused_reason != 'baja')
         AND NOT EXISTS (SELECT 1 FROM app_sessions s WHERE s.phone = u.phone)
         AND NOT EXISTS (SELECT 1 FROM user_events e WHERE e.phone = u.phone AND e.kind = 'anuncio' AND e.reason = 'iphone')`,
      )
      .all() as any[]
  )
    .map(rowToUser)
    .filter((u) => !isAppKey(u.phone) && u.phone !== demo);
  const open = candidates.filter((u) => isEnabled(u.country));
  const [from, until] = config.sendHours;
  const users = open.filter((u) => {
    const { hour } = localNow(u.country, at);
    return hour >= from && hour < until;
  });
  const progress = () => {
    const row = db
      .prepare(
        `SELECT COUNT(DISTINCT e.phone) AS announced,
                COUNT(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM app_sessions s WHERE s.phone = e.phone) THEN e.phone END) AS joined
         FROM user_events e WHERE e.kind = 'anuncio' AND e.reason = 'iphone'`,
      )
      .get() as { announced: number; joined: number };
    return { announced: row.announced, joined: row.joined };
  };
  const out: IphoneAnnouncement = {
    to: users.length,
    later: open.length - users.length,
    other_countries: candidates.length - open.length,
    sent: 0,
    failed: 0,
    errors: [],
    ...progress(),
  };
  if (opts.dryRun) return out;
  for (const user of users) {
    const { link } = newAppLink(db, user.phone, at.getTime());
    const token = link.slice(link.lastIndexOf("/a/") + 3);
    // Una clave por persona: si se corre de nuevo, Vatio no le manda el anuncio dos veces.
    const key = createHash("sha256").update(`${user.phone}|anuncio-iphone`).digest("hex").slice(0, 32);
    try {
      let res = await send({ to: user.phone, text: iphoneText(link), key });
      if (res.code === "outside_window") {
        res = await send({
          to: user.phone,
          text: iphoneText(link),
          key: `${key}-t`,
          template: { name: config.vatio.iphoneTemplate, language: "es", params: [], buttons: [{ index: 0, params: [token] }] },
        });
      }
      if (res.status !== 200 && res.status !== 202) {
        if (res.code === "opted_out") pauseUser(db, user.phone, "baja");
        throw new Error(`Vatio ${res.status} ${res.code ?? ""} al anunciar el App Store: ${res.message ?? ""}`);
      }
      db.prepare("INSERT INTO user_events (phone, at, kind, reason) VALUES (?, ?, 'anuncio', 'iphone')").run(user.phone, at.toISOString());
      out.sent++;
    } catch (e) {
      out.failed++;
      // Sin teléfonos: esto se imprime en el log de GitHub Actions, que es público.
      out.errors.push((e as Error).message.replace(/\+?\d[\d ]{6,}\d/g, "…"));
    }
  }
  return { ...out, ...progress() };
}

/**
 * Reanuda a quien quedó en pausa por no responder y después escribió: Vatio marca la respuesta en el aviso de la pausa.
 * Solo por `resumeCheckDays` días; después la reanudan el agente o cualquier herramienta que use (ver `engaged`). Si su
 * país está cerrado, en vez de volver pasa a la lista de espera: respondió, así que le escribimos cuando abra.
 */
export async function resumeReplied(db: DatabaseSync, replied: Replied, errors: string[], at = new Date()): Promise<number> {
  const since = new Date(at.getTime() - config.resumeCheckDays * 86_400_000).toISOString();
  const paused = db
    .prepare("SELECT phone, country, last_message_id FROM users WHERE active = 0 AND paused_reason = 'sin_respuesta' AND paused_at >= ? AND last_message_id IS NOT NULL")
    .all(since) as Array<{ phone: string; country: User["country"]; last_message_id: number }>;
  let resumed = 0;
  for (const u of paused) {
    if (!(await repliedTo(u.last_message_id, replied, errors))) continue;
    if (!isEnabled(u.country)) pauseUser(db, u.phone, "pais");
    else if (resumeUser(db, u.phone)) resumed++;
  }
  return resumed;
}

export type CountrySync = { paused: number; reopened: number; waiting: number; failed: number; errors: string[] };

/**
 * Lleva a las personas al estado de su país (`COUNTRIES`):
 * - Quien sigue activo en un país cerrado pasa a la lista de espera (pausa `pais`) con un aviso, en el horario de su
 *   país: en el chat de la app si la tiene, o por WhatsApp, como texto o con la plantilla `countryPauseTemplate`. Sus
 *   pendientes se borran. Si el aviso no sale (la plantilla todavía no está aprobada), sigue activo y se reintenta en
 *   la próxima corrida; mientras tanto no recibe avisos, porque `matchAll` y `notifyAll` solo ven los países abiertos.
 * - Quien está en la lista de espera de un país que abrió vuelve, con los avisos de los últimos días, como un perfil
 *   nuevo: su primer mensaje de avisos es el "te escribo apenas volvamos a abrir" que le prometimos.
 * Va al principio de la corrida: la ingesta de Computrabajo recorre las regiones de las personas activas.
 */
export async function syncCountries(
  db: DatabaseSync,
  send: Sender,
  opts: { at?: Date; ignoreSchedule?: boolean; whatsapp?: boolean } = {},
): Promise<CountrySync> {
  const at = opts.at ?? new Date();
  const whatsapp = opts.whatsapp ?? !config.whatsappPaused;
  const out: CountrySync = { paused: 0, reopened: 0, waiting: 0, failed: 0, errors: [] };
  const back = new Date(at.getTime() - 3 * 86_400_000).toISOString();
  const waiting = db
    .prepare(`SELECT phone FROM users WHERE active = 0 AND paused_reason = 'pais' AND country IN (${enabledSql()})`)
    .all() as Array<{ phone: string }>;
  for (const { phone } of waiting) {
    if (!resumeUser(db, phone, at.toISOString())) continue;
    db.prepare("UPDATE users SET matched_until = ? WHERE phone = ?").run(back, phone);
    out.reopened++;
  }
  const closing = (db.prepare(`SELECT * FROM users WHERE active = 1 AND country NOT IN (${enabledSql()})`).all() as any[]).map(rowToUser);
  for (const user of closing) {
    if (!opts.ignoreSchedule && canMessageNow({ country: user.country, last_notified_at: null }, at) !== true) {
      out.waiting++;
      continue;
    }
    try {
      // La cuenta de revisión de las tiendas no es un número de verdad: queda en espera sin aviso.
      const reached = user.phone === normalizePhone(config.app.demoPhone) || (await sendCountryNotice(db, user, send, at, whatsapp));
      // Si resultó que se dio de baja, ya quedó en pausa por eso.
      if (reached) pauseUser(db, user.phone, "pais", at.toISOString());
      db.prepare("DELETE FROM deliveries WHERE phone = ? AND status = 'pending'").run(user.phone);
      out.paused++;
    } catch (e) {
      out.failed++;
      out.errors.push((e as Error).message);
    }
  }
  return out;
}

/**
 * El aviso de la lista de espera: en el chat de la app si tiene una conversación ahí, si no por WhatsApp. Con WhatsApp
 * en pausa (`whatsapp` false), quien no lo tiene en la app pasa a la lista de espera sin aviso.
 */
async function sendCountryNotice(db: DatabaseSync, user: User, send: Sender, at: Date, whatsapp = true): Promise<boolean> {
  const country = COUNTRIES[user.country];
  const text = countryPauseText(country);
  const key = createHash("sha256").update(`${user.phone}|pais|${user.country}|${localNow(user.country, at).date}`).digest("hex").slice(0, 32);
  if (db.prepare("SELECT 1 FROM app_sessions WHERE phone = ? LIMIT 1").get(user.phone)) {
    const res = await send({ to: user.phone, text, key: `${key}-app`, ...appRecipient(user.phone, config.app.identityKey, at) });
    if (res.status === 200 || res.status === 202) {
      db.prepare("UPDATE users SET last_notified_at = ? WHERE phone = ?").run(at.toISOString(), user.phone);
      return true;
    }
    if (res.code === "opted_out") {
      pauseUser(db, user.phone, "baja");
      return false;
    }
    if (res.code !== NO_APP_CHAT) throw new Error(`Vatio ${res.status} ${res.code ?? ""} al avisar la lista de espera: ${res.message ?? ""}`);
  }
  if (!whatsapp) return true;
  return sendNotice(db, user, send, { text, key, template: config.vatio.countryPauseTemplate, params: [country] }, at);
}

/**
 * Si se le puede escribir ahora: entre las 8 y las 19 h de su país, y un mensaje automático al día. Otro el mismo día
 * solo si la conversación está tibia, porque respondió al anterior: entonces devuelve "if_replied" y quien llama le
 * pregunta a Vatio. Lo que no sale ahora queda pendiente para la próxima corrida, o para cuando la persona escriba y el
 * agente se lo entregue con `avisos_pendientes`.
 */
export function canMessageNow(user: Pick<User, "country" | "last_notified_at">, at = new Date()): boolean | "if_replied" {
  const { hour, date } = localNow(user.country, at);
  const [from, to] = config.sendHours;
  if (hour < from || hour >= to) return false;
  if (!user.last_notified_at) return true;
  return localNow(user.country, new Date(user.last_notified_at)).date === date ? "if_replied" : true;
}

/** Si la persona respondió el mensaje con ese id en Vatio; null si Vatio falla (el error queda en `errors`). */
async function repliedTo(id: number, replied: Replied, errors: string[]): Promise<boolean | null> {
  try {
    return await replied(id);
  } catch (e) {
    errors.push((e as Error).message);
    return null;
  }
}

/** Los pendientes que todavía calzan: uno aprobado con un perfil anterior se revisa contra el de hoy y se descarta. */
function freshPending(db: DatabaseSync, user: User, limit: number): Job[] {
  const stale = db.prepare("UPDATE deliveries SET status = 'rejected', reason = 'ya no calza con el perfil' WHERE phone = ? AND job_id = ?");
  return pendingJobs(db, user.phone, limit).filter((j) => passesFilters(user, j) || (stale.run(user.phone, j.id), false));
}

/** La notificación de avisos nuevos: cuántos y el cargo del primero. Al tocarla, la app abre los avisos. */
export function pushMessage(jobs: Job[]): PushMessage {
  const first = templateTitle(jobs[0]!.title, 70);
  return {
    titulo: jobs.length === 1 ? "Encontré un aviso nuevo para ti" : `Encontré ${jobs.length} avisos nuevos para ti`,
    texto: jobs.length === 1 ? first : `${first} y ${jobs.length - 1} más`,
    datos: { pantalla: "avisos" },
  };
}

/**
 * A quien tiene la app, Chamba le escribe sus avisos en el chat de la app, el mismo mensaje que por WhatsApp (Vatio lo
 * escribe ahí sin pasar por WhatsApp), así que puede responderle ahí mismo. Con las notificaciones activadas, le llega
 * una que abre los avisos: si no escribió en las últimas 8 horas, Vatio los deja en una conversación nueva, y las apps
 * abren la que tenían. Si Vatio no tiene dónde escribirle, le llega solo la notificación con todos sus avisos; sin
 * notificaciones, esperan. null si no tenía avisos.
 */
async function appTo(
  db: DatabaseSync,
  user: User,
  send: Sender,
  devices: Device[],
  push: PushSender | null,
  errors: string[],
  at = new Date(),
  identityKey = config.app.identityKey,
): Promise<"app" | "push" | "held" | "failed" | null> {
  const jobs = freshPending(db, user, config.maxJobsPerMessage * 3).slice(0, config.maxJobsPerMessage);
  if (!jobs.length) return null;
  const total = (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(user.phone) as { n: number }).n;
  const day = localNow(user.country, at).date;
  const key = createHash("sha256").update(`${user.phone}|app|${day}|${jobs.map((j) => j.id).join(",")}`).digest("hex").slice(0, 32);
  const res = await send({ to: user.phone, text: formatMessage(jobs, user.phone, total - jobs.length), key, ...appRecipient(user.phone, identityKey, at) });
  if (res.status === 200 || res.status === 202) {
    markSent(db, user.phone, jobs.map((j) => j.id));
    db.prepare("UPDATE users SET last_notified_at = ? WHERE phone = ?").run(at.toISOString(), user.phone);
    // El mensaje ya está en el chat: si la notificación falla, lo ve al abrir la app.
    if (push && devices.length) await pushToDevices(db, devices, push, pushMessage(jobs)).catch((e: Error) => errors.push(e.message));
    return "app";
  }
  // Se dio de baja en el chat de la app: como por WhatsApp, su búsqueda queda en pausa.
  if (res.code === "opted_out") {
    pauseUser(db, user.phone, "baja");
    return "failed";
  }
  if (res.code !== NO_APP_CHAT) throw new Error(`Vatio ${res.status} ${res.code ?? ""}: ${res.message ?? ""}`);
  if (!push || !devices.length) return "held";
  return (await pushTo(db, user, freshPending(db, user, 100), devices, push, at)) ? "push" : "failed";
}

/**
 * Le manda la notificación de avisos nuevos a cada dispositivo de la persona y deja los avisos como entregados en la
 * app. false si no llegó a ninguno: sus avisos siguen pendientes.
 */
async function pushTo(db: DatabaseSync, user: User, jobs: Job[], devices: Device[], push: PushSender, at = new Date()): Promise<boolean> {
  if (!(await pushToDevices(db, devices, push, pushMessage(jobs)))) return false;
  markSent(db, user.phone, jobs.map((j) => j.id));
  db.prepare("UPDATE users SET last_notified_at = ? WHERE phone = ?").run(at.toISOString(), user.phone);
  return true;
}

/** Manda una notificación a cada dispositivo; un token que ya no sirve se olvida. true si llegó a alguno. */
async function pushToDevices(db: DatabaseSync, devices: Device[], push: PushSender, msg: PushMessage): Promise<boolean> {
  let delivered = 0;
  let error: Error | null = null;
  for (const d of devices) {
    try {
      if ((await push(d, msg)) === "ok") delivered++;
      else forgetDevice(db, d.token);
    } catch (e) {
      error = e as Error;
    }
  }
  if (!delivered && error) throw error;
  return delivered > 0;
}

export const WELCOME_TEXT = "¡Listo, ya estás en la app! Tu búsqueda quedó igual que en WhatsApp, así que no tienes que contarme nada de nuevo.";
export const WELCOME_NO_JOBS = "Los avisos que ya te mandé están en el maletín, arriba a la derecha. Te escribo aquí apenas encuentre más.";

export async function welcomeToApp(db: DatabaseSync, phone: string, send: Sender, identityKey = config.app.identityKey, at = new Date()): Promise<boolean> {
  const user = getUser(db, phone);
  if (!user) return false;
  const jobs = freshPending(db, user, config.maxJobsPerMessage * 3).slice(0, config.maxJobsPerMessage);
  const total = (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(phone) as { n: number }).n;
  const text = [WELCOME_TEXT, jobs.length ? formatMessage(jobs, phone, total - jobs.length) : WELCOME_NO_JOBS].join("\n\n");
  const key = createHash("sha256").update(`${phone}|bienvenida|${at.toISOString()}`).digest("hex").slice(0, 32);
  const res = await send({ to: phone, text, key, ...appRecipient(phone, identityKey, at) });
  if (res.status !== 200 && res.status !== 202) throw new Error(`Vatio ${res.status} ${res.code ?? ""} al darle la bienvenida en la app: ${res.message ?? ""}`);
  if (jobs.length) {
    markSent(db, phone, jobs.map((j) => j.id));
    db.prepare("UPDATE users SET last_notified_at = ? WHERE phone = ?").run(at.toISOString(), phone);
  }
  return true;
}

export function pendingJobs(db: DatabaseSync, phone: string, limit: number): Job[] {
  return db
    .prepare(
      `SELECT j.* FROM deliveries d JOIN jobs j ON j.id = d.job_id
       WHERE d.phone = ? AND d.status = 'pending' ORDER BY d.score DESC LIMIT ?`,
    )
    .all(phone, limit)
    .map((r: any) => {
      const { embedding: _e, ...job } = r;
      return job as Job;
    });
}

export function markSent(db: DatabaseSync, phone: string, jobIds: string[]): void {
  const stmt = db.prepare(
    `INSERT INTO deliveries (phone, job_id, status, token, created_at, sent_at) VALUES (?, ?, 'sent', ?, ?, ?)
     ON CONFLICT (phone, job_id) DO UPDATE SET status = 'sent', token = excluded.token, sent_at = excluded.sent_at`,
  );
  const t = now();
  for (const id of jobIds) stmt.run(phone, id, linkToken(phone, id), t, t);
}

async function sendTo(db: DatabaseSync, user: User, jobs: Job[], send: Sender, at = new Date()): Promise<SendResult> {
  const total = (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(user.phone) as { n: number }).n;
  const text = formatMessage(jobs, user.phone, total - jobs.length);
  // La clave cambia cada día: con la ventana cerrada los avisos siguen pendientes, y la plantilla de mañana con los mismos
  // avisos, que dice otro total, con la clave de hoy era un 409 idempotency_conflict, y nunca salía.
  const day = localNow(user.country, at).date;
  const key = createHash("sha256").update(`${user.phone}|${day}|${jobs.map((j) => j.id).join(",")}`).digest("hex").slice(0, 32);

  const first = await send({ to: user.phone, text, key });
  if (first.status === 200 || first.status === 202) {
    markSent(db, user.phone, jobs.map((j) => j.id));
    db.prepare("UPDATE users SET last_notified_at = ?, last_message_id = ? WHERE phone = ?").run(at.toISOString(), first.id ?? null, user.phone);
    return "sent";
  }
  if (first.code === "opted_out") {
    pauseUser(db, user.phone, "baja");
    return "failed";
  }
  if (first.code !== "outside_window") throw new Error(`Vatio ${first.status} ${first.code ?? ""}: ${first.message ?? ""}`);

  const second = await send({
    to: user.phone,
    text,
    key: `${key}-t`,
    template: {
      name: config.vatio.template,
      language: "es",
      params: templateParams(config.vatio.template, total, jobs[0]!.title),
    },
  });
  if (second.status !== 200 && second.status !== 202) {
    throw new Error(`Vatio ${second.status} ${second.code ?? ""}: ${second.message ?? ""}`);
  }
  db.prepare("UPDATE users SET last_notified_at = ?, last_message_id = ? WHERE phone = ?").run(at.toISOString(), second.id ?? null, user.phone);
  return "template";
}

/** Le avisa a la persona que su búsqueda quedó en pausa porque no respondía, con la plantilla `pauseTemplate`. */
async function sendPauseNotice(db: DatabaseSync, user: User, send: Sender, at = new Date()): Promise<void> {
  const key = createHash("sha256").update(`${user.phone}|pausa|${user.last_message_id ?? ""}`).digest("hex").slice(0, 32);
  await sendNotice(db, user, send, { text: PAUSE_TEXT, key, template: config.vatio.pauseTemplate, params: [] }, at);
}

/**
 * Un aviso de una vez por WhatsApp: como texto si la ventana de 24 h está abierta, o con la plantilla aprobada con el
 * mismo texto. Su id queda como el del último mensaje, para saber cuándo responde. false si se dio de baja: su búsqueda
 * queda en pausa por eso.
 */
async function sendNotice(
  db: DatabaseSync,
  user: User,
  send: Sender,
  notice: { text: string; key: string; template: string; params: string[] },
  at: Date,
): Promise<boolean> {
  let res = await send({ to: user.phone, text: notice.text, key: notice.key });
  if (res.code === "outside_window") {
    const template = { name: notice.template, language: "es", params: notice.params };
    res = await send({ to: user.phone, text: notice.text, key: `${notice.key}-t`, template });
  }
  if (res.status !== 200 && res.status !== 202) {
    if (res.code !== "opted_out") throw new Error(`Vatio ${res.status} ${res.code ?? ""} con la plantilla ${notice.template}: ${res.message ?? ""}`);
    pauseUser(db, user.phone, "baja");
    return false;
  }
  db.prepare("UPDATE users SET last_notified_at = ?, last_message_id = ? WHERE phone = ?").run(at.toISOString(), res.id ?? null, user.phone);
  return true;
}
