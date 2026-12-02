import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { phoneId } from "./admin.ts";
import { config } from "./config.ts";
import { getUser, now } from "./db.ts";
import { signJwt } from "./jwt.ts";
import { passesFilters } from "./match.ts";
import { markSent, pendingJobs } from "./notify.ts";
import { COUNTRIES, ENABLED_COUNTRIES, countryOfPhone, normalizePhone, regionLabel } from "./text.ts";
import { redeemAppLink } from "./links.ts";
import { ToolError, preferencesOf, present, type Tools } from "./tools.ts";

/**
 * La API de la app de iOS y Android (/app/*). La app nativa entra con el link de un solo uso que Chamba manda por
 * WhatsApp (/app/canjear); la de Flutter (1.0), con su número y un código que le llega por WhatsApp (/app/entrar y
 * /app/verificar). La sesión es un token por dispositivo. Con ella la app lee su perfil y sus avisos, opina, pausa y borra, y recibe
 * el token firmado con el que el chat de Chamba (el SDK de Vatio) sabe quién es: lleva su número en `phone_number`,
 * así que las herramientas del agente funcionan igual que en WhatsApp.
 */

/** Manda el código por WhatsApp. `key` es la clave de idempotencia: una por código. */
export type CodeSender = (phone: string, code: string, key: string) => Promise<void>;

export const vatioCodeSender: CodeSender = async (phone, code, key) => {
  const res = await fetch(`${config.vatio.baseUrl}/api/server/v1/${config.vatio.workspace}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${config.vatio.serverKey}`, "idempotency-key": key },
    body: JSON.stringify({ to: phone, template: { name: config.app.codeTemplate, language: "es", code } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 200 || res.status === 202) return;
  const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  console.error(`Vatio ${res.status} ${body.error?.code ?? ""} al mandar el código: ${body.error?.message ?? ""}`);
  throw new ToolError(502, "No pudimos mandarte el código por WhatsApp. Revisa el número o inténtalo de nuevo en un rato.");
};

/** Cuánto dura un código, cuántas veces se puede errar, y cada cuánto y cuántos se mandan. */
export const CODE_MINUTES = 10;
const CODE_ATTEMPTS = 5;
const CODE_EVERY_SECONDS = 60;
const CODES_PER_DAY = 5;
const CODES_PER_IP_HOUR = 10;
/** Links canjeados (bien o mal) por IP y hora: adivinar un token de 24 caracteres no es posible, pero se acota igual. */
const LINKS_PER_IP_HOUR = 30;
/** Cuánto vale el token del chat; la app pide otro cada vez que se abre. */
const CHAT_TOKEN_HOURS = 12;

const SUPPORTED = `Por ahora está en ${ENABLED_COUNTRIES.map((c) => COUNTRIES[c]).join(", ")}.`;
const secret = () => config.backendApiKey || "dev";
const codeHash = (phone: string, code: string) => createHmac("sha256", secret()).update(`code|${phone}|${code}`).digest("hex");
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** El token que el SDK de Vatio le pasa a Chamba: quién es la persona, por 12 horas. */
export function chatToken(phone: string, name: string | null, key: string, at = Date.now()) {
  const exp = Math.floor(at / 1000) + CHAT_TOKEN_HOURS * 3600;
  const claims = { sub: phoneId(phone), aud: config.vatio.workspace, exp, phone_number: phone, ...(name ? { name } : {}) };
  return { workspace: config.vatio.workspace, token: signJwt(claims, key), vence: new Date(exp * 1000).toISOString() };
}

export type AppDeps = {
  sendCode?: CodeSender;
  /** La llave privada que firma el token del chat. Vacía: la app no abre el chat. */
  identityKey?: string;
  /** El número y el código fijos para la revisión de las tiendas. */
  demo?: { phone: string; code: string };
};

export type AppReply = { status: number; body: unknown; phone?: string };

export function createAppApi(db: DatabaseSync, tools: Tools, deps: AppDeps = {}) {
  const sendCode = deps.sendCode ?? vatioCodeSender;
  const identityKey = deps.identityKey ?? config.app.identityKey;
  const demo = deps.demo ?? { phone: normalizePhone(config.app.demoPhone), code: config.app.demoCode };
  const isDemo = (phone: string) => Boolean(demo.phone && demo.code && phone === demo.phone);
  const byIp = new Map<string, number[]>();
  const linksByIp = new Map<string, number[]>();

  function phoneOf(raw: string): string {
    const phone = normalizePhone(raw);
    if (phone.length < 10) throw new ToolError(422, "Revisa el número: va con el código del país, como +56 9 1234 5678.");
    if (!countryOfPhone(phone)) throw new ToolError(422, `Hola Chamba todavía no está en el país de ese número. ${SUPPORTED}`);
    return phone;
  }

  /** Pide un código: le llega por WhatsApp. Un número recibe uno por minuto y cinco al día. */
  async function login(input: unknown, ip: string) {
    const phone = phoneOf(z.object({ telefono: z.string() }).parse(input).telefono);
    if (isDemo(phone)) return { phone, body: { enviado: true, minutos: CODE_MINUTES } };
    const t = Date.now();
    const day = new Date(t).toISOString().slice(0, 10);
    const prev = db.prepare("SELECT sent_at, day, sent_count FROM login_codes WHERE phone = ?").get(phone) as
      | { sent_at: string; day: string; sent_count: number }
      | undefined;
    if (prev && t - Date.parse(prev.sent_at) < CODE_EVERY_SECONDS * 1000) {
      throw new ToolError(429, "Ya te mandamos un código por WhatsApp. Si no te llegó, pide otro en un minuto.");
    }
    const count = prev && prev.day === day ? prev.sent_count : 0;
    if (count >= CODES_PER_DAY) throw new ToolError(429, "Pediste muchos códigos hoy. Inténtalo de nuevo mañana.");
    const recent = (byIp.get(ip) ?? []).filter((at) => t - at < 3_600_000);
    if (recent.length >= CODES_PER_IP_HOUR) throw new ToolError(429, "Demasiados intentos. Inténtalo de nuevo en un rato.");
    byIp.set(ip, [...recent, t]);
    if (byIp.size > 10_000) byIp.clear();

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await sendCode(phone, code, `codigo-${randomBytes(12).toString("hex")}`);
    db.prepare(
      `INSERT INTO login_codes (phone, code_hash, expires_at, attempts, sent_at, day, sent_count) VALUES (?, ?, ?, 0, ?, ?, ?)
       ON CONFLICT (phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0,
         sent_at = excluded.sent_at, day = excluded.day, sent_count = excluded.sent_count`,
    ).run(phone, codeHash(phone, code), new Date(t + CODE_MINUTES * 60_000).toISOString(), new Date(t).toISOString(), day, count + 1);
    return { phone, body: { enviado: true, minutos: CODE_MINUTES } };
  }

  /** Revisa el código y abre una sesión. El código sirve una vez, por 10 minutos y hasta cinco intentos. */
  function verify(input: unknown) {
    const p = z.object({ telefono: z.string(), codigo: z.string() }).parse(input);
    const phone = phoneOf(p.telefono);
    const code = p.codigo.replace(/\D/g, "");
    if (isDemo(phone)) {
      if (!same(code, demo.code)) throw new ToolError(422, "El código no es ese. Revisa el último que te llegó por WhatsApp.");
    } else {
      const row = db.prepare("SELECT code_hash, expires_at, attempts FROM login_codes WHERE phone = ?").get(phone) as
        | { code_hash: string; expires_at: string; attempts: number }
        | undefined;
      if (!row || Date.parse(row.expires_at) <= Date.now() || row.attempts >= CODE_ATTEMPTS) {
        throw new ToolError(410, "Ese código ya no sirve. Pide uno nuevo.");
      }
      if (!same(codeHash(phone, code), row.code_hash)) {
        db.prepare("UPDATE login_codes SET attempts = attempts + 1 WHERE phone = ?").run(phone);
        throw new ToolError(422, "El código no es ese. Revisa el último que te llegó por WhatsApp.");
      }
      // Usado: vence ya, y la fila se queda para contar los códigos del día.
      db.prepare("UPDATE login_codes SET expires_at = ? WHERE phone = ?").run(now(), phone);
    }
    return openSession(phone);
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
    const recent = (linksByIp.get(ip) ?? []).filter((at) => t - at < 3_600_000);
    if (recent.length >= LINKS_PER_IP_HOUR) throw new ToolError(429, "Demasiados intentos. Inténtalo de nuevo en un rato.");
    linksByIp.set(ip, [...recent, t]);
    if (linksByIp.size > 10_000) linksByIp.clear();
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
      telefono: phone,
      pais: COUNTRIES[user?.country ?? countryOfPhone(phone)!],
      // Las regiones con su nombre, no la clave con que se guardan.
      perfil: user ? { ...preferencesOf(user), regiones: user.regions.map((r) => regionLabel(user.country, r)) } : null,
      avisos_activos: user ? user.active : null,
      // Los que esperan en el historial sin que los haya visto: los marca el ícono del menú de la app.
      avisos_nuevos: (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(phone) as { n: number }).n,
      // Va en el link que comparte (utm_content), para saber cuántas visitas trae cada uno. No revela su número.
      ref: phoneId(phone).slice(0, 8),
      chat: identityKey ? chatToken(phone, user?.name ?? null, identityKey) : null,
    };
  }

  /**
   * Los avisos de la persona, los más nuevos primero: los que le mandamos por cualquier canal y los que estaban por
   * mandar, que desde ahora cuentan como entregados (`nuevo`). Un pendiente que ya no calza con su perfil se descarta,
   * como al mandarlo por WhatsApp.
   */
  function avisos(phone: string) {
    const user = getUser(db, phone);
    if (!user) return { avisos: [] };
    const stale = db.prepare("UPDATE deliveries SET status = 'rejected', reason = 'ya no calza con el perfil' WHERE phone = ? AND job_id = ?");
    const fresh = pendingJobs(db, phone, 100).filter((j) => passesFilters(user, j) || (stale.run(phone, j.id), false));
    markSent(db, phone, fresh.map((j) => j.id));
    const isNew = new Set(fresh.map((j) => j.id));
    const rows = db
      .prepare(
        `SELECT j.id, j.source, j.country, j.url, j.title, j.company, j.location, j.modality, j.job_type, j.salary, j.description,
                j.published_at, d.useful, d.applied, d.sent_at
         FROM deliveries d JOIN jobs j ON j.id = d.job_id
         WHERE d.phone = ? AND d.status = 'sent' ORDER BY d.sent_at DESC, d.score DESC LIMIT 60`,
      )
      .all(phone) as Array<Record<string, any>>;
    return {
      avisos: rows.map((r) => ({
        ...present(r as any, phone),
        descripcion: (r.description as string).slice(0, 2000),
        enviado: r.sent_at,
        nuevo: isNew.has(r.id),
        util: r.useful === null ? null : r.useful === 1,
        postulo: r.applied === 1,
      })),
    };
  }

  const object = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

  return async function handle(
    method: string,
    path: string,
    auth: string | undefined,
    readBody: () => Promise<unknown>,
    ip: string,
  ): Promise<AppReply> {
    if (method === "POST" && path === "/app/entrar") {
      const r = await login(await readBody(), ip);
      return { status: 200, body: r.body, phone: r.phone };
    }
    if (method === "POST" && path === "/app/verificar") {
      const r = verify(await readBody());
      return { status: 200, body: r.body, phone: r.phone };
    }
    if (method === "POST" && path === "/app/canjear") {
      const r = redeem(await readBody(), ip);
      return { status: 200, body: r.body, phone: r.phone };
    }
    const s = session(auth);
    const ok = (body: unknown): AppReply => ({ status: 200, body, phone: s.phone });
    if (method === "GET" && path === "/app/yo") return ok(me(s.phone));
    if (method === "GET" && path === "/app/avisos") return ok(avisos(s.phone));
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
 * Sin secreto o sin llave contesta 404 y la conversación de WhatsApp sigue anónima, como hasta ahora.
 */
export function vatioIdentify(
  raw: string,
  signature: string | undefined,
  opts: { secret?: string; identityKey?: string; at?: number } = {},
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
  const phone = normalizePhone(event.phone ?? "");
  if (event.event !== "contact.identify" || event.channel !== "whatsapp" || phone.length < 10) return { status: 404, body: { error: "No existe" } };
  return { status: 200, body: { identity: chatToken(phone, null, key, at).token } };
}
