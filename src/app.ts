import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { phoneId } from "./admin.ts";
import { config } from "./config.ts";
import { getUser, now } from "./db.ts";
import { chatToken } from "./identity.ts";
import { passesFilters } from "./match.ts";
import { markSent, pendingJobs, vatioSender, welcomeToApp, type Sender } from "./notify.ts";
import { COUNTRIES, countryOfKey, isAppKey, newAppKey, normalizePhone, regionLabel } from "./text.ts";
import { redeemAppLink } from "./links.ts";
import { ToolError, preferencesOf, present, type Tools } from "./tools.ts";

/**
 * La API de la app de iOS y Android (/app/*). Quien es nuevo empieza sin escribir nada (/app/empezar): queda con una
 * clave propia en vez de número (`app_…`, ver isAppKey). Quien ya hablaba con Chamba por WhatsApp entra con el link de
 * un solo uso que Chamba le manda (/app/canjear), y llega con su búsqueda. La sesión es un token por dispositivo. Con ella la app lee su perfil
 * y sus avisos, opina, pausa y borra, y recibe el token firmado con el que el chat de Chamba (el SDK de Vatio) sabe
 * quién es: lleva su número en `phone_number`, así que las herramientas del agente funcionan igual que en WhatsApp.
 */

/** Links canjeados (bien o mal) por IP y hora: adivinar un token de 24 caracteres no es posible, pero se acota igual. */
const LINKS_PER_IP_HOUR = 30;
/** Personas nuevas por IP y hora: empezar no pide nada, así que se acota para que nadie llene la base. */
const STARTS_PER_IP_HOUR = 10;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export { chatToken };

export type AppDeps = {
  /** La llave privada que firma el token del chat. Vacía: la app no abre el chat. */
  identityKey?: string;
  /** El número de la cuenta de revisión de las tiendas y su código fijo, que sirve como su link. */
  demo?: { phone: string; code: string };
  send?: Sender | null;
};

export type AppReply = { status: number; body: unknown; phone?: string };

export function createAppApi(db: DatabaseSync, tools: Tools, deps: AppDeps = {}) {
  const identityKey = deps.identityKey ?? config.app.identityKey;
  const demo = deps.demo ?? { phone: normalizePhone(config.app.demoPhone), code: config.app.demoCode };
  const send = deps.send === undefined ? (config.vatio.serverKey ? vatioSender : null) : deps.send;
  const linksByIp = new Map<string, number[]>();
  const startsByIp = new Map<string, number[]>();

  /** true si la IP todavía puede, y anota el intento. */
  function allow(byIp: Map<string, number[]>, ip: string, max: number) {
    const t = Date.now();
    const recent = (byIp.get(ip) ?? []).filter((at) => t - at < 3_600_000);
    if (recent.length >= max) return false;
    byIp.set(ip, [...recent, t]);
    if (byIp.size > 10_000) byIp.clear();
    return true;
  }

  /**
   * Alguien nuevo empieza en la app sin escribir nada: una clave propia, con el país que dice su teléfono (`pais`, el
   * código de dos letras; si no es uno abierto, Chamba le pregunta dónde busca), y su sesión.
   */
  function start(input: unknown, ip: string) {
    const p = z.object({ pais: z.string().trim().max(10).optional() }).parse(input ?? {});
    if (!allow(startsByIp, ip, STARTS_PER_IP_HOUR)) throw new ToolError(429, "Demasiados intentos. Inténtalo de nuevo en un rato.");
    const key = newAppKey(p.pais, randomBytes(10).toString("hex"));
    db.prepare("INSERT INTO user_events (phone, at, kind, reason) VALUES (?, ?, 'empieza', 'app')").run(key, now());
    return openSession(key);
  }

  /**
   * Canjea el link que Chamba mandó por WhatsApp (holachamba.com/a/<token>) por una sesión: la forma de entrar de la app
   * nativa, sin número ni código. Acepta el link entero, que es lo que se pega. El código fijo de la revisión de las
   * tiendas sirve como link de la cuenta de revisión.
   */
  function redeem(input: unknown, ip: string) {
    const raw = z.object({ token: z.string().trim().min(4).max(500) }).parse(input).token;
    const token = raw.match(/\/a\/([\w-]+)/)?.[1] ?? raw;
    const t = Date.now();
    if (!allow(linksByIp, ip, LINKS_PER_IP_HOUR)) throw new ToolError(429, "Demasiados intentos. Inténtalo de nuevo en un rato.");
    const phone = demo.phone && demo.code && same(token, demo.code) ? demo.phone : redeemAppLink(db, token, t);
    if (!phone) throw new ToolError(410, "Ese link ya no sirve. Pídele uno nuevo a Chamba por WhatsApp.");
    return openSession(phone);
  }

  function openSession(phone: string) {
    const token = randomBytes(32).toString("base64url");
    const t = now();
    db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at) VALUES (?, ?, ?, ?)").run(tokenHash(token), phone, t, t);
    return { phone, body: { sesion: token, ...me(phone) } };
  }

  /** La clave de quien empezó sin número, si esa es la sesión que trae. */
  function anonymous(auth: string | undefined): string | null {
    const token = auth?.match(/^Bearer (\S+)$/)?.[1];
    const row = token ? (db.prepare("SELECT phone FROM app_sessions WHERE token_hash = ?").get(tokenHash(token)) as { phone: string } | undefined) : undefined;
    return row && isAppKey(row.phone) ? row.phone : null;
  }

  function session(auth: string | undefined): { phone: string; hash: string } {
    const token = auth?.match(/^Bearer (\S+)$/)?.[1];
    const hash = token ? tokenHash(token) : "";
    const row = hash ? (db.prepare("SELECT phone FROM app_sessions WHERE token_hash = ?").get(hash) as { phone: string } | undefined) : undefined;
    if (!row) throw new ToolError(401, "Tu sesión se cerró. Vuelve a entrar.");
    db.prepare("UPDATE app_sessions SET seen_at = ? WHERE token_hash = ?").run(now(), hash);
    return { phone: row.phone, hash };
  }

  /** La persona: su perfil (null si todavía no le contó a Chamba qué busca) y el token del chat. */
  function me(phone: string) {
    const user = getUser(db, phone);
    return {
      // Quien empezó en la app no tiene número.
      telefono: isAppKey(phone) ? null : phone,
      // null si su teléfono no dice un país abierto y todavía no le contó a Chamba dónde busca.
      pais: COUNTRIES[(user?.country ?? countryOfKey(phone))!] ?? null,
      // Las regiones con su nombre, no la clave con que se guardan.
      perfil: user ? { ...preferencesOf(user), regiones: user.regions.map((r) => regionLabel(user.country, r)) } : null,
      avisos_activos: user ? user.active : null,
      // Los que todavía no ve en el historial (por mandar, o que Chamba ya le mandó al chat): los marca el maletín.
      avisos_nuevos: (
        db
          .prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND (status = 'pending' OR (status = 'sent' AND viewed_at IS NULL))")
          .get(phone) as { n: number }
      ).n,
      // Va en el link que comparte (utm_content), para saber cuántas visitas trae cada uno. No revela su número.
      ref: phoneId(phone).slice(0, 8),
      chat: identityKey ? chatToken(phone, user?.name ?? null, identityKey) : null,
    };
  }

  /**
   * Los avisos de la persona, los más nuevos primero: los que le mandamos por cualquier canal y los que estaban por
   * mandar, que desde ahora cuentan como entregados. `nuevo` es el que aparece por primera vez en el historial, aunque
   * Chamba ya se lo haya mandado al chat. Un pendiente que ya no calza con su perfil se descarta, como al mandarlo por
   * WhatsApp.
   */
  function avisos(phone: string) {
    const user = getUser(db, phone);
    if (!user) return { avisos: [] };
    const stale = db.prepare("UPDATE deliveries SET status = 'rejected', reason = 'ya no calza con el perfil' WHERE phone = ? AND job_id = ?");
    const fresh = pendingJobs(db, phone, 100).filter((j) => passesFilters(user, j) || (stale.run(phone, j.id), false));
    markSent(db, phone, fresh.map((j) => j.id));
    const rows = db
      .prepare(
        `SELECT j.id, j.source, j.country, j.url, j.title, j.company, j.location, j.modality, j.job_type, j.salary, j.description,
                j.published_at, d.useful, d.applied, d.sent_at, d.viewed_at
         FROM deliveries d JOIN jobs j ON j.id = d.job_id
         WHERE d.phone = ? AND d.status = 'sent' ORDER BY d.sent_at DESC, d.score DESC LIMIT 60`,
      )
      .all(phone) as Array<Record<string, any>>;
    db.prepare("UPDATE deliveries SET viewed_at = ? WHERE phone = ? AND status = 'sent' AND viewed_at IS NULL").run(now(), phone);
    return { avisos: rows.map((r) => avisoView(r, phone)) };
  }

  /**
   * Un aviso que Chamba le mandó a la persona, por el token de su link (holachamba.com/r/<token>): el que toca en el
   * chat se abre en la app. Abrirlo lo marca visto, como abrir el historial.
   */
  function aviso(phone: string, token: string) {
    const r = db
      .prepare(
        `SELECT j.id, j.source, j.country, j.url, j.title, j.company, j.location, j.modality, j.job_type, j.salary, j.description,
                j.published_at, d.useful, d.applied, d.sent_at, d.viewed_at
         FROM deliveries d JOIN jobs j ON j.id = d.job_id
         WHERE d.phone = ? AND d.token = ?`,
      )
      .get(phone, token.toLowerCase()) as Record<string, any> | undefined;
    if (!r) throw new ToolError(404, "Ese aviso ya no está disponible.");
    db.prepare("UPDATE deliveries SET viewed_at = ? WHERE phone = ? AND job_id = ? AND viewed_at IS NULL").run(now(), phone, r.id);
    return avisoView(r, phone);
  }

  const avisoView = (r: Record<string, any>, phone: string) => ({
    ...present(r as any, phone),
    descripcion: (r.description as string).slice(0, 2000),
    enviado: r.sent_at,
    nuevo: r.viewed_at === null,
    util: r.useful === null ? null : r.useful === 1,
    postulo: r.applied === 1,
  });

  const object = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

  return async function handle(
    method: string,
    path: string,
    auth: string | undefined,
    readBody: () => Promise<unknown>,
    ip: string,
  ): Promise<AppReply> {
    if (method === "POST" && path === "/app/empezar") {
      const r = start(await readBody(), ip);
      return { status: 200, body: r.body, phone: r.phone };
    }
    if (method === "POST" && path === "/app/canjear") {
      const r = redeem(await readBody(), ip);
      // Si había empezado sin número en este teléfono, entra a su búsqueda de WhatsApp y lo de antes se borra: nadie
      // más podría volver a esa clave.
      const before = anonymous(auth);
      if (before && before !== r.phone) await tools.borrar_mis_datos({ phone: before });
      if (send && r.phone !== demo.phone) {
        const welcomed = welcomeToApp(db, r.phone, send, identityKey).catch((e: Error) => console.error("bienvenida en la app:", e.message));
        await Promise.race([welcomed, new Promise((ok) => setTimeout(ok, 5000).unref())]);
      }
      return { status: 200, body: r.body, phone: r.phone };
    }
    const s = session(auth);
    const ok = (body: unknown): AppReply => ({ status: 200, body, phone: s.phone });
    if (method === "GET" && path === "/app/yo") return ok(me(s.phone));
    if (method === "GET" && path === "/app/avisos") return ok(avisos(s.phone));
    const link = method === "GET" ? path.match(/^\/app\/avisos\/([a-zA-Z0-9]{4,64})$/) : null;
    if (link) return ok(aviso(s.phone, link[1]!));
    if (method === "POST" && path === "/app/opinion") {
      return ok(await tools.registrar_opinion({ ...object(await readBody()), phone: s.phone }));
    }
    if (method === "POST" && path === "/app/pausa") {
      if (!getUser(db, s.phone)) throw new ToolError(409, "Primero cuéntale a Chamba qué buscas.");
      return ok(await tools.pausar_avisos({ ...object(await readBody()), phone: s.phone }));
    }
    if (method === "POST" && path === "/app/push") {
      // "ios-sandbox": una build de desarrollo, cuyo token es del ambiente de pruebas de APNs.
      const p = z.object({ token: z.string().min(10).max(4096), plataforma: z.enum(["ios", "ios-sandbox", "android"]) }).parse(await readBody());
      // Un dispositivo recibe las notificaciones de una sola sesión: la última que entró en él.
      db.prepare("UPDATE app_sessions SET push_token = NULL, platform = NULL WHERE push_token = ? AND token_hash != ?").run(p.token, s.hash);
      db.prepare("UPDATE app_sessions SET push_token = ?, platform = ? WHERE token_hash = ?").run(p.token, p.plataforma, s.hash);
      return ok({ guardado: true });
    }
    // Tocó Compartir Chamba: si la mandó y por dónde (la app que eligió, cuando el teléfono lo dice).
    if (method === "POST" && path === "/app/compartir") {
      const p = z
        .object({ resultado: z.enum(["enviada", "cancelada", "no_disponible"]), app: z.string().trim().max(120).optional() })
        .parse(await readBody());
      const motivo = p.resultado === "enviada" && p.app ? `enviada ${p.app}` : p.resultado;
      db.prepare("INSERT INTO user_events (phone, at, kind, reason) VALUES (?, ?, 'comparte', ?)").run(s.phone, now(), motivo);
      return ok({ anotada: true });
    }
    if (method === "POST" && path === "/app/salir") {
      // Sin número no hay cómo volver a entrar: salir es borrar todo.
      if (isAppKey(s.phone)) return ok({ salio: true, ...(await tools.borrar_mis_datos({ phone: s.phone })) });
      db.prepare("DELETE FROM app_sessions WHERE token_hash = ?").run(s.hash);
      return ok({ salio: true });
    }
    // Borra todo, sesiones incluidas (borrar_mis_datos).
    if (method === "POST" && path === "/app/borrar") return ok(await tools.borrar_mis_datos({ phone: s.phone }));
    throw new ToolError(404, "No existe");
  };
}

export type AppApi = ReturnType<typeof createAppApi>;

/**
 * El identify_url de Vatio: cuando alguien escribe por WhatsApp, Vatio pregunta quién es ese número, firmado con el
 * secreto del webhook (`Vatio-Signature: t=…,v1=…`, HMAC-SHA256 de "t.cuerpo"). Se contesta con la misma identidad
 * que lleva el chat de la app (sub = phoneId del número): para Chamba, la persona de WhatsApp y la de la app son una.
 * Sin secreto o sin llave contesta 404 y la conversación de WhatsApp sigue anónima, como hasta ahora. Con WhatsApp
 * cerrado a gente nueva (`known`), también a un número sin perfil: el agente lo ve como `Authenticated: no` y, antes de
 * responderle, revisa si tiene su búsqueda (ver `appOnlyReply` en tools.ts).
 * Este mismo URL es el endpoint del webhook, sin eventos elegidos, y Vatio le manda todos (el ping de test_webhook,
 * los de cada mensaje): firmados, se reciben y se ignoran con 200, para que Vatio no apague el endpoint por fallas.
 */
export function vatioIdentify(
  raw: string,
  signature: string | undefined,
  opts: { secret?: string; identityKey?: string; at?: number; known?: (phone: string) => boolean } = {},
): { status: number; body: unknown } {
  const secret = opts.secret ?? config.app.vatioWebhookSecret;
  const key = opts.identityKey ?? config.app.identityKey;
  const at = opts.at ?? Date.now();
  if (!secret || !key) return { status: 404, body: { error: "No existe" } };
  const parts = (signature ?? "").split(",").map((p) => p.trim().split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const expected = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  const signed = parts.some(([k, v]) => k === "v1" && v !== undefined && same(v, expected));
  if (!signed || !Number.isFinite(t) || Math.abs(at / 1000 - t) > 300) return { status: 401, body: { error: "Firma inválida" } };
  const event = JSON.parse(raw) as { event?: string; channel?: string; phone?: string };
  if (event.event !== "contact.identify") return { status: 200, body: { ok: true } };
  const phone = normalizePhone(event.phone ?? "");
  if (event.channel !== "whatsapp" || phone.length < 10) return { status: 404, body: { error: "No existe" } };
  if (opts.known && !opts.known(phone)) return { status: 404, body: { error: "No existe" } };
  return { status: 200, body: { identity: chatToken(phone, null, key, at).token } };
}
