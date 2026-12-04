import { ENTRAR_HTML } from "./entrar.js";

// Sirve site/ y, en la portada, adapta lo que depende del país del visitante (request.cf.country,
// que Cloudflare resuelve por IP): el país primero en la tabla de fuentes, la ciudad del chat de ejemplo
// y el precio de Chamba Pro. La URL es la misma para todos.

// Precio de Chamba Pro: unos 5 USD llevados a un precio redondo (1.014 CLP por dólar el 22-11-2026). Desde el
// 2-12-2026 el servicio está abierto solo en Chile; México ($99 MXN, Guadalajara), Perú (S/ 16.90, Lima) y Colombia
// ($16.900 COP, Medellín) volverían aquí al abrir. Quien visita desde otro país ve la página tal cual, en dólares.
export const GEO = {
  CL: { name: "Chile", city: "Santiago", place: "Providencia, Región Metropolitana", price: "$4.990" },
};

const setGeo = (html, key, value) =>
  // Con una función y no con "$1...": un precio como "$16.900" se leería como el grupo $1.
  html.replace(new RegExp(`(<(span|b) data-geo="${key}">)[^<]*(</\\2>)`, "g"), (_m, open, _tag, close) => open + value + close);

/** La portada para un país. Un país sin servicio (o desconocido) recibe la página tal cual. */
export function personalize(html, country) {
  const geo = GEO[country];
  if (!geo) return html;
  let out = setGeo(html, "city", geo.city);
  out = setGeo(out, "place", geo.place);
  out = setGeo(out, "price", geo.price);
  // La fila del país pasa al comienzo de la tabla.
  const row = out.match(new RegExp(`[ \\t]*<tr data-country="${country}">[\\s\\S]*?</tr>\\n?`));
  const body = out.indexOf("<tbody>");
  if (row && body >= 0) {
    out = out.replace(row[0], "");
    const at = out.indexOf("<tbody>") + "<tbody>".length;
    out = `${out.slice(0, at)}\n${row[0].replace(/\n?$/, "")}${out.slice(at)}`;
  }
  return out;
}

// La landing vive en holachamba.com. Los dominios de antes (chambeando.app, www.chambeando.app, las páginas de
// chambeando.urcalab.com) y www.holachamba.com redirigen ahí con la misma ruta.
export const HOME = "https://holachamba.com";

// Los links de los avisos (/r/<token>) los atiende el backend: cuenta el clic y redirige al portal. En holachamba.com
// el worker responde todo el dominio, así que se los pasa sin seguir la redirección (el navegador va directo al
// portal). Los links ya enviados con chambeando.app siguen igual, sin pasar por la redirección a holachamba.com.
// En chambeando.urcalab.com el worker no tiene la ruta /r/ y el pedido llega al backend por su cuenta.
// Lo mismo con /analytics.json, las cifras que muestra /analytics.
export const BACKEND = "https://chambeando.urcalab.com";

/** El pedido de un link de aviso, para el backend: solo las cabeceras que sirven y la IP de quien hizo clic. */
export function toBackend(request) {
  const url = new URL(request.url);
  const headers = new Headers();
  for (const name of ["user-agent", "accept", "accept-language"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("x-forwarded-for", ip);
  return new Request(BACKEND + url.pathname + url.search, { method: request.method, headers, redirect: "manual" });
}

/**
 * Las invitaciones que se comparten desde la app (holachamba.com/i/<ref>): llevan a la portada con UTM, para que Umami
 * cuente cuántas visitas trae compartir Chamba y quién las trajo (utm_content es el ref de esa persona, no su número).
 * null si la ruta no es una invitación.
 */
export function invitation(pathname) {
  const ref = pathname.match(/^\/i\/([0-9a-f]{4,16})\/?$/)?.[1];
  if (!ref) return null;
  const utm = new URLSearchParams({ utm_source: "app", utm_medium: "compartir", utm_campaign: "chamba", utm_content: ref });
  return `${HOME}/?${utm}`;
}

/**
 * Los links para entrar a la app (holachamba.com/a/<token>, que Chamba manda por WhatsApp) abren la app si está
 * instalada: iOS lo comprueba en apple-app-site-association y Android en assetlinks.json. Android verifica el
 * certificado con que está firmada la app instalada: la llave de subida de Urcalab y la que Google Play usa para
 * firmar lo que distribuye.
 */
export const IOS_APP_ID = "37AKWW8NZ2.com.holachamba.app";
export const ANDROID_PACKAGE = "com.holachamba.app";
export const ANDROID_CERTS = [
  // La que usa Google Play para firmar lo que distribuye (Play Console → Firma de apps).
  "04:BC:66:3B:05:ED:F8:63:56:60:C9:80:12:3E:1C:72:8F:AB:21:7D:74:20:D9:67:8C:E0:0F:A1:14:74:19:F7",
  // La llave de subida de Urcalab (urcalab-upload.jks): la de las builds que se instalan sin pasar por Play.
  "94:AE:90:58:57:3E:C2:A5:A9:EA:E0:DB:7E:72:4D:E9:58:80:ED:E6:86:0E:50:71:06:7A:AD:B6:02:6F:0C:B7",
];

export const APP_STORE = "https://apps.apple.com/app/id6841686265";
// Si la app de iPhone ya está en el App Store. Mientras Apple la revisa, el link del App Store no lleva a ninguna
// parte: /app y la página del link de entrar le dicen al iPhone que llega pronto. Al aprobarla, true (y los botones
// "Muy pronto en el App Store" de site/ vuelven a ser links).
export const IOS_READY = false;
export const GOOGLE_PLAY = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;

/**
 * holachamba.com/app, el link para bajar Chamba (el botón del navbar, la bio de Instagram): lleva a la tienda del
 * teléfono. Desde un computador, o un teléfono que no se reconoce, a los botones de las dos tiendas de la portada; desde
 * un iPhone también, mientras la app de iPhone no está en el App Store (`IOS_READY`).
 */
export function storeFor(userAgent, iosReady = IOS_READY) {
  if (/Android/i.test(userAgent)) return GOOGLE_PLAY;
  if (iosReady && /iPhone|iPad|iPod/i.test(userAgent)) return APP_STORE;
  return `${HOME}/#bajar`;
}

/** Los archivos de /.well-known que piden iOS y Android para abrir los links en la app; null si es otra ruta. */
export function wellKnown(pathname) {
  if (pathname === "/.well-known/apple-app-site-association") {
    return { applinks: { details: [{ appIDs: [IOS_APP_ID], components: [{ "/": "/a/*", comment: "Entrar a la app con el link de Chamba" }] }] } };
  }
  if (pathname === "/.well-known/assetlinks.json") {
    return [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: ANDROID_CERTS } }];
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    if (pathname.startsWith("/r/") || pathname === "/analytics.json") return fetch(toBackend(request));
    const invite = invitation(pathname);
    if (invite) return Response.redirect(invite, 302);
    if (url.origin !== HOME) return Response.redirect(HOME + pathname + url.search, 301);
    if (pathname === "/app" || pathname === "/app/") return Response.redirect(storeFor(request.headers.get("user-agent") ?? ""), 302);
    const known = wellKnown(pathname);
    if (known) return Response.json(known, { headers: { "cache-control": "public, max-age=3600" } });
    // Sin la app instalada, el link de entrar muestra cómo bajarla (entrar.js). El token va en la ruta: que no quede
    // en ningún caché.
    if (/^\/a\/[\w-]{4,64}\/?$/.test(pathname)) {
      return new Response(ENTRAR_HTML.replace("__IOS_READY__", String(IOS_READY)), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
    }
    const res = await env.ASSETS.fetch(request);
    const type = res.headers.get("content-type") ?? "";
    if (pathname !== "/" || !res.ok || !type.includes("text/html")) return res;
    const country = request.cf?.country ?? "";
    const headers = new Headers(res.headers);
    // La respuesta cambia por país: que ningún caché intermedio la comparta.
    headers.set("cache-control", "private, max-age=0, must-revalidate");
    headers.delete("etag");
    headers.delete("content-length");
    return new Response(personalize(await res.text(), country), { status: res.status, headers });
  },
};
