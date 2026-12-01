import type { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { signJwt } from "./jwt.ts";

/** Lo que dice una notificación: `datos` llega a la app para saber qué pantalla abrir. */
export type PushMessage = { titulo: string; texto: string; datos: Record<string, string> };

export type Device = { token: string; platform: string | null };

/** Manda una notificación a un dispositivo: "invalid" si su token ya no sirve (desinstaló la app o cambió de equipo). */
export type PushSender = (device: Device, msg: PushMessage) => Promise<"ok" | "invalid">;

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

/** El que usa el servidor: Firebase si está la cuenta de servicio; si no, sin push. */
export const defaultPush: PushSender | null = (() => {
  if (!config.app.fcmServiceAccount) return null;
  try {
    return fcmSender(config.app.fcmServiceAccount);
  } catch (e) {
    console.error("FCM_SERVICE_ACCOUNT no es una cuenta de servicio válida; las notificaciones quedan apagadas:", (e as Error).message);
    return null;
  }
})();
