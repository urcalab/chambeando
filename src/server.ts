import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { ZodError } from "zod";
import { config } from "./config.ts";
import { ingestNewRegions, runCycle } from "./cycle.ts";
import { getUser, openDb } from "./db.ts";
import { llmJudge, type Judge } from "./llm.ts";
import { localEmbedder, type Embedder } from "./embed.ts";
import { createAdmin, logCall } from "./admin.ts";
import { createAppApi, vatioIdentify, type AppDeps } from "./app.ts";
import { publicStats } from "./analytics.ts";
import { recordClick, stats } from "./feedback.ts";
import { COUNTRIES, MAX_AGE_DAYS, userKey, type Country } from "./text.ts";
import { ToolError, appOnlyReply, createProfileSaver, createTools, preferencesOf, type ToolHooks } from "./tools.ts";

function authorized(req: IncomingMessage, key: string): boolean {
  const given = Buffer.from(req.headers.authorization ?? "");
  const expected = Buffer.from(`Bearer ${key}`);
  return key.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

async function readText(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 100_000) throw new ToolError(413, "Cuerpo demasiado grande");
  }
  return body;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readText(req);
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    throw new ToolError(400, "El cuerpo no es JSON");
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

// La landing es una página estática; se lee una vez al arrancar. En producción la raíz la responde un Worker de
// Cloudflare (landing/wrangler.jsonc) y esta copia no recibe tráfico: queda como respaldo si se quita la ruta del Worker.
const LANDING = (() => {
  try {
    return readFileSync(new URL("../site/index.html", import.meta.url));
  } catch {
    return null;
  }
})();

function clientIp(req: IncomingMessage): string | null {
  const h = (name: string) => {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  };
  return h("cf-connecting-ip") ?? h("x-forwarded-for")?.split(",")[0]?.trim() ?? req.socket.remoteAddress ?? null;
}

const num = (v: string | null, fallback: number, max: number) => Math.min(Math.max(Number(v) || fallback, 1), max);

export function createApp(
  db: DatabaseSync,
  embed: Embedder,
  apiKey: string,
  judge: Judge | null = null,
  adminKey = config.adminApiKey,
  hooks: ToolHooks = {},
  appDeps: AppDeps = {},
  /** Si ya puede atender: hasta entonces /health responde 503 y kamal-proxy le sigue mandando todo al contenedor anterior. */
  isReady: () => boolean = () => true,
) {
  const tools = createTools(db, embed, judge, hooks);
  const appApi = createAppApi(db, tools, appDeps);
  const saveProfile = createProfileSaver(db, embed, hooks);
  const admin = createAdmin(db);
  // Las cifras públicas se calculan a lo más cada 30 segundos, por mucho que se pidan.
  let analytics: { at: number; body: string } | null = null;
  return createServer(async (req, res) => {
    const started = performance.now();
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname;
    // Para el registro forense: quién llamó y, si la llamada trae un teléfono, a quién se refiere.
    const audit: { caller: string; phone: string | null; error: string | null; skip: boolean } = {
      caller: "anon", phone: null, error: null, skip: path === "/health" || path === "/" || path === "/index.html" || path === "/analytics.json",
    };
    res.on("finish", () => {
      if (audit.skip) return;
      try {
        logCall(db, { method: req.method ?? "?", path: path + url.search, status: res.statusCode, ms: performance.now() - started,
          caller: audit.caller, ip: clientIp(req), phone: audit.phone, error: audit.error });
      } catch (e) {
        console.error("no se pudo registrar la llamada:", e);
      }
    });
    try {
      if ((req.method === "GET" || req.method === "HEAD") && (path === "/" || path === "/index.html") && LANDING) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" });
        return res.end(req.method === "HEAD" ? undefined : LANDING);
      }
      if (req.method === "GET" && path === "/health") {
        if (!isReady()) return send(res, 503, { ok: false, cargando: true });
        const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
        return send(res, 200, { ok: true, jobs: count("jobs"), users: count("users") });
      }
      // Las cifras de chambeando.app/analytics: públicas, y cualquiera las puede leer desde otro sitio.
      if ((req.method === "GET" || req.method === "HEAD") && path === "/analytics.json") {
        if (!analytics || Date.now() - analytics.at > 30_000) analytics = { at: Date.now(), body: JSON.stringify(publicStats(db)) };
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30", "access-control-allow-origin": "*",
        });
        return res.end(req.method === "HEAD" ? undefined : analytics.body);
      }
      // Links de los avisos: públicos, cuentan el clic y redirigen al portal.
      const token = req.method === "GET" ? path.match(/^\/r\/([A-Za-z0-9_-]{1,32})$/)?.[1] : undefined;
      if (token) {
        const target = recordClick(db, token);
        if (!target) {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          return res.end("Este aviso ya no está disponible.");
        }
        res.writeHead(302, { location: target, "cache-control": "no-store", "referrer-policy": "no-referrer" });
        return res.end();
      }
      if (path.startsWith("/admin/")) {
        if (!adminKey) return send(res, 503, { error: "La consola está apagada: falta ADMIN_API_KEY" });
        if (!authorized(req, adminKey)) return send(res, 401, { error: "No autorizado" });
        audit.caller = "admin";
        const userId = path.match(/^\/admin\/users\/([0-9a-f]{16})$/)?.[1];
        // Lo único que la consola escribe: las preferencias de una persona, con los mismos campos que
        // guardar_preferencias. No le busca ni le marca avisos; la próxima corrida evalúa con el perfil corregido.
        if (req.method === "PATCH" && userId) {
          const phone = admin.phoneOf(userId);
          if (!phone) return send(res, 404, { error: "No existe" });
          audit.phone = phone;
          const body = await readJson(req);
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new ToolError(400, "El cuerpo tiene que ser un objeto");
          const { user } = await saveProfile({ ...body, phone });
          return send(res, 200, { id: userId, preferencias: preferencesOf(user) });
        }
        if (req.method !== "GET") return send(res, 405, { error: "La consola solo lee, salvo PATCH /admin/users/:id" });
        const q = url.searchParams;
        if (path === "/admin/overview") return send(res, 200, admin.overview(num(q.get("days"), 7, 90)));
        if (path === "/admin/sources") return send(res, 200, admin.sources());
        if (path === "/admin/users") return send(res, 200, admin.users(num(q.get("limit"), 100, 1000)));
        if (userId) {
          const user = admin.user(userId);
          return user ? send(res, 200, user) : send(res, 404, { error: "No existe" });
        }
        if (path === "/admin/jobs") {
          const country = q.get("country")?.toUpperCase();
          if (country && !Object.hasOwn(COUNTRIES, country)) return send(res, 400, { error: `País desconocido: ${country}` });
          return send(res, 200, admin.jobs({
            q: q.getAll("q"), country: country as Country | undefined, region: q.get("region") || undefined,
            source: q.get("source") || undefined, days: num(q.get("days"), MAX_AGE_DAYS, config.jobRetentionDays),
            all: q.get("all") === "1", limit: num(q.get("limit"), 50, 1000),
          }));
        }
        if (path === "/admin/runs") return send(res, 200, admin.runs(num(q.get("limit"), 24, 500)));
        if (path === "/admin/log") {
          return send(res, 200, admin.log({
            limit: num(q.get("limit"), 200, 2000), path: q.get("path") ?? undefined,
            caller: q.get("caller") ?? undefined, status: Number(q.get("status")) || undefined,
          }));
        }
        return send(res, 404, { error: "No existe" });
      }
      // La app de iOS y Android: empieza sin nada o entra con el link de Chamba, y después usa su propia sesión (app.ts).
      if (path.startsWith("/app/")) {
        audit.caller = "app";
        const out = await appApi(req.method ?? "GET", path, req.headers.authorization, () => readJson(req), clientIp(req) ?? "?");
        if (out.phone) audit.phone = out.phone;
        return send(res, out.status, out.body);
      }
      // Vatio pregunta quién es un número de WhatsApp; la firma del webhook es la autorización (app.ts).
      if (req.method === "POST" && path === "/vatio/identify") {
        audit.caller = "vatio";
        const known = config.whatsappClosed ? (phone: string) => getUser(db, phone) !== null : undefined;
        const out = vatioIdentify(await readText(req), req.headers["vatio-signature"] as string | undefined, { known });
        return send(res, out.status, out.body);
      }
      if (!authorized(req, apiKey)) return send(res, 401, { error: "No autorizado" });
      audit.caller = "backend"; // la clave que usa Vatio para las herramientas
      if (req.method === "GET" && path === "/stats") {
        const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 7, 1), 90);
        return send(res, 200, stats(db, days));
      }
      const name = path.match(/^\/tools\/([a-z_]+)$/)?.[1];
      if (req.method === "POST" && name && Object.hasOwn(tools, name)) {
        const body = await readJson(req);
        const phone = (body as { phone?: unknown })?.phone;
        if (typeof phone === "string") audit.phone = userKey(phone);
        return send(res, 200, appOnlyReply(db, name, body) ?? (await tools[name as keyof typeof tools](body)));
      }
      if (req.method === "POST" && path === "/run") return send(res, 200, await runCycle(db, embed));
      send(res, 404, { error: "No existe" });
    } catch (e) {
      audit.error = (e as Error).message;
      if (e instanceof ToolError) return send(res, e.status, { error: e.message });
      if (e instanceof ZodError) {
        return send(res, 422, { error: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      }
      console.error(e);
      send(res, 500, { error: "Error interno" });
    }
  });
}

if (import.meta.main) {
  if (!config.backendApiKey) throw new Error("Falta BACKEND_API_KEY");
  const db = openDb(config.dbPath);
  // Un perfil nuevo o cambiado puede pedir regiones que la corrida no recorre: se traen en segundo plano.
  const hooks: ToolHooks = {
    profileSaved: (old, user) => {
      Promise.resolve()
        .then(() => ingestNewRegions(db, localEmbedder, old, user))
        .then((r) => r && console.log(new Date().toISOString(), "regiones nuevas:", JSON.stringify(r)))
        .catch((e) => console.error("ingesta de regiones nuevas falló:", e));
    },
  };
  // El modelo de embeddings se carga antes de decirse sano: así la primera persona después de un deploy no espera a
  // que cargue. Si no carga, se atiende igual (las búsquedas lo vuelven a intentar) para no trabar el deploy.
  let ready = false;
  localEmbedder(["listo"], "query")
    .catch((e) => console.error("no se pudo cargar el modelo de embeddings:", e))
    .finally(() => (ready = true));
  createApp(db, localEmbedder, config.backendApiKey, config.llm.apiKey ? llmJudge : null, config.adminApiKey, hooks, {}, () => ready).listen(
    config.port,
    () => console.log(`chambeando escuchando en :${config.port}`),
  );
  const tick = () =>
    runCycle(db, localEmbedder)
      .then((r) => console.log(new Date().toISOString(), JSON.stringify(r)))
      .catch((e) => console.error("corrida falló:", e));
  // setInterval desborda sobre 2^31 ms (~24 días) y pasaría a disparar sin pausa.
  const every = Math.min(config.ingestEveryMinutes * 60_000, 2 ** 31 - 1);
  const first = firstRunIn(db, every);
  console.log(`primera corrida en ${Math.round(first / 60_000)} min`);
  setTimeout(() => {
    tick();
    setInterval(tick, every);
  }, first);
}

/**
 * Cuándo va la primera corrida después de arrancar. Antes iba al tiro: cada deploy corría una entera (ingesta,
 * extracción, juez y envíos) en el contenedor nuevo mientras el anterior seguía atendiendo, en el mismo droplet sin
 * swap. El 1 de diciembre hubo ocho deploys en media hora en pleno lanzamiento, y entre medio hubo 502 y timeouts.
 * Ahora va cuando le toca según la última que terminó, y como mínimo un minuto después de arrancar, cuando el
 * contenedor anterior ya se apagó. Si la última no terminó (el deploy la cortó), se repite a ese minuto.
 */
export function firstRunIn(db: DatabaseSync, every: number, at = Date.now()): number {
  const last = db.prepare("SELECT started_at, finished_at FROM ingest_runs ORDER BY id DESC LIMIT 1").get() as
    | { started_at: string; finished_at: string | null }
    | undefined;
  const soonest = 60_000;
  if (!last?.finished_at) return soonest;
  return Math.min(every, Math.max(soonest, Date.parse(last.started_at) + every - at));
}
