import { phoneId } from "./admin.ts";
import { config } from "./config.ts";
import { signJwt } from "./jwt.ts";
import { isAppKey } from "./text.ts";

/**
 * Cuánto vale el token del chat; la app pide otro cada vez que se abre. Vatio lo guarda en la conversación y con él
 * corren las herramientas: vencido, responden como si no hubiera nadie (`missing_contact_phone`). Con 12 horas le
 * pasaba a quien volvía al día siguiente a una conversación que la app abría sin volver a identificarla, y a los
 * recordatorios del agente que corren horas después (14 conversaciones de Android del 5 al 8 de diciembre de 2026).
 */
const CHAT_TOKEN_HOURS = 30 * 24;

/**
 * El token que el SDK de Vatio le pasa a Chamba: quién es la persona, por 30 días. Con número lo lleva en
 * `phone_number`, y las herramientas la reconocen por él como por WhatsApp. Quien empezó en la app sin número es su
 * clave (`app_…`), que va como `sub`: las herramientas la reciben como `$auth.subject`, y el backend le escribe en el
 * chat de la app mandándole este mismo token a Vatio (`identity`).
 */
export const chatSub = (key: string) => (isAppKey(key) ? key : phoneId(key));

export function chatToken(key: string, name: string | null, privateKey: string, at = Date.now()) {
  const exp = Math.floor(at / 1000) + CHAT_TOKEN_HOURS * 3600;
  const who = isAppKey(key) ? { sub: key } : { sub: chatSub(key), phone_number: key };
  const claims = { ...who, aud: config.vatio.workspace, exp, ...(name ? { name } : {}) };
  return { workspace: config.vatio.workspace, token: signJwt(claims, privateKey), vence: new Date(exp * 1000).toISOString() };
}
