import { createPrivateKey, sign } from "node:crypto";
import { connect, type ClientHttp2Session } from "node:http2";
import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { signJwt } from "./jwt.ts";

/** Lo que dice una notificación: `datos` llega a la app para saber qué pantalla abrir. */
export type PushMessage = { titulo: string; texto: string; datos: Record<string, string> };

/** `platform`: "android" (token de Firebase), "ios" o "ios-sandbox" (token de APNs de una build de desarrollo). */
export type Device = { token: string; platform: string | null };

/**
 * Manda una notificación a un dispositivo: "invalid" si su token ya no sirve (desinstaló la app o cambió de equipo).
 * `platforms`, si está, son las plataformas a las que sabe mandar: a un dispositivo de otra no se le intenta.
 */
export type PushSender = ((device: Device, msg: PushMessage) => Promise<"ok" | "invalid">) & { platforms?: ReadonlySet<string> };

/** Los dispositivos con la app y las notificaciones activadas de una persona. */
export function devicesOf(db: DatabaseSync, phone: string): Device[] {
  return db
    .prepare("SELECT DISTINCT push_token AS token, platform FROM app_sessions WHERE phone = ? AND push_token IS NOT NULL")
    .all(phone) as Device[];
}

/** Olvida un token que Firebase dice que ya no sirve. */
export function forgetDevice(db: DatabaseSync, token: string): void {
  db.prepare("UPDATE app_sessions SET push_token = NULL, platform = NULL WHERE push_token = ?").run(token);
}

/**
 * Firebase Cloud Messaging (API HTTP v1), que entrega en Android y, con la llave de APNs cargada en Firebase, en
 * iOS. Entra con la cuenta de servicio: firma un JWT y lo cambia por un token de acceso que dura una hora.
 */
export function fcmSender(serviceAccountJson: string): PushSender {
  const sa = JSON.parse(serviceAccountJson) as { project_id: string; client_email: string; private_key: string };
  sa.private_key = sa.private_key.replace(/\\n/g, "\n");
  createPrivateKey(sa.private_key);
  let access: { token: string; until: number } | null = null;

  async function accessToken(): Promise<string> {
    if (access && access.until > Date.now()) return access.token;
    const iat = Math.floor(Date.now() / 1000);
    const assertion = signJwt(
      { iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 },
      sa.private_key,
    );
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !body.access_token) throw new Error(`Firebase no dio acceso: ${res.status} ${body.error ?? ""}`);
    access = { token: body.access_token, until: Date.now() + ((body.expires_in ?? 3600) - 300) * 1000 };
    return access.token;
  }

  return async (device, msg) => {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await accessToken()}` },
      body: JSON.stringify({
        message: {
          token: device.token,
          notification: { title: msg.titulo, body: msg.texto },
          data: msg.datos,
          android: { priority: "high", notification: { channel_id: "avisos" } },
          apns: { payload: { aps: { sound: "default" } } },
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return "ok";
    const body = (await res.json().catch(() => ({}))) as {
      error?: { status?: string; message?: string; details?: Array<{ errorCode?: string }> };
    };
    const code = body.error?.details?.find((d) => d.errorCode)?.errorCode ?? body.error?.status;
    const badToken = code === "INVALID_ARGUMENT" && /registration token/i.test(body.error?.message ?? "");
    if (res.status === 404 || code === "UNREGISTERED" || badToken) return "invalid";
    throw new Error(`Firebase ${res.status} ${code ?? ""}: ${body.error?.message ?? ""}`);
  };
}

/** La llave de APNs del equipo de Apple (.p8) y el bundle id de la app. `hosts` cambia los de Apple (en las pruebas). */
export type ApnsKey = { keyId: string; teamId: string; key: string; topic: string; hosts?: { production: string; sandbox: string } };

/**
 * Apple Push Notification service directo, sin Firebase en la app de iOS: HTTP/2 a Apple con un JWT ES256 firmado con
 * la llave del equipo, que Apple acepta por hasta una hora. Las builds de desarrollo registran tokens del ambiente
 * sandbox ("ios-sandbox"), que solo sirven allá.
 */
export function apnsSender(k: ApnsKey): PushSender {
  const key = createPrivateKey(k.key);
  let jwt: { token: string; until: number } | null = null;
  const sessions = new Map<string, ClientHttp2Session>();

  function bearer(): string {
    if (jwt && jwt.until > Date.now()) return jwt.token;
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const head = `${b64({ alg: "ES256", kid: k.keyId })}.${b64({ iss: k.teamId, iat: Math.floor(Date.now() / 1000) })}`;
    const signature = sign("sha256", Buffer.from(head), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
    // Apple pide no renovarlo más de una vez cada 20 minutos ni usarlo pasada una hora.
    jwt = { token: `${head}.${signature}`, until: Date.now() + 40 * 60_000 };
    return jwt.token;
  }

  function session(origin: string): ClientHttp2Session {
    const open = sessions.get(origin);
    if (open && !open.closed && !open.destroyed) return open;
    const s = connect(origin);
    s.on("error", () => sessions.delete(origin));
    s.on("close", () => sessions.delete(origin));
    s.setTimeout(5 * 60_000, () => s.close()); // sin envíos por un rato, se cierra
    s.unref(); // que una conexión abierta no impida que el proceso termine
    sessions.set(origin, s);
    return s;
  }

  return (device, msg) =>
    new Promise((resolve, reject) => {
      const hosts = k.hosts ?? { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };
      const origin = device.platform === "ios-sandbox" ? hosts.sandbox : hosts.production;
      const req = session(origin).request({
        ":method": "POST",
        ":path": `/3/device/${device.token}`,
        authorization: `bearer ${bearer()}`,
        "apns-topic": k.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "content-type": "application/json",
      });
      let status = 0;
      let body = "";
      req.setEncoding("utf8");
      req.on("response", (h) => (status = Number(h[":status"])));
      req.on("data", (c: string) => (body += c));
      req.setTimeout(30_000, () => req.close());
      req.on("error", reject);
      req.on("close", () => {
        if (status === 200) return resolve("ok");
        let reason = "";
        try {
          reason = (JSON.parse(body) as { reason?: string }).reason ?? "";
        } catch {}
        if (status === 410 || ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"].includes(reason)) return resolve("invalid");
        reject(new Error(`APNs ${status || "sin respuesta"} ${reason}`));
      });
      req.end(JSON.stringify({ aps: { alert: { title: msg.titulo, body: msg.texto }, sound: "default" }, ...msg.datos }));
    });
}

/** Un solo sender para el notificador: cada dispositivo va por el de su plataforma (APNs en iOS, Firebase en Android). */
export function routedPush(senders: { android?: PushSender | null; ios?: PushSender | null }): PushSender | null {
  const { android, ios } = senders;
  if (!android && !ios) return null;
  const platforms = new Set([...(android ? ["android"] : []), ...(ios ? ["ios", "ios-sandbox"] : [])]);
  const route: PushSender = (device, msg) => {
    const sender = device.platform?.startsWith("ios") ? ios : android;
    if (!sender) throw new Error(`Sin push para ${device.platform}`);
    return sender(device, msg);
  };
  route.platforms = platforms;
  return route;
}

/** El que usa el servidor: APNs y Firebase según lo que esté configurado; sin ninguno, sin push. */
export const defaultPush: PushSender | null = (() => {
  const make = (what: string, build: () => PushSender) => {
    try {
      return build();
    } catch (e) {
      console.error(`${what} no es válida; esas notificaciones quedan apagadas:`, (e as Error).message);
      return null;
    }
  };
  const { fcmServiceAccount, apns } = config.app;
  return routedPush({
    android: fcmServiceAccount ? make("FCM_SERVICE_ACCOUNT", () => fcmSender(fcmServiceAccount)) : null,
    ios: apns.keyId && apns.key ? make("La llave de APNs", () => apnsSender(apns)) : null,
  });
})();
