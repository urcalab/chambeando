import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import worker, { ANDROID_PACKAGE, APP_STORE, GOOGLE_PLAY, IOS_APP_ID, IOS_READY, invitation, personalize, storeFor } from "./src/index.js";

const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
const order = (h) => [...h.matchAll(/<tr data-country="(\w+)">/g)].map((m) => m[1]);

test("la portada muestra Chile, y en Chile el precio en pesos", () => {
  assert.deepEqual(order(html), ["CL"]);
  const cl = personalize(html, "CL");
  assert.deepEqual(order(cl), ["CL"]);
  assert.match(cl, /<span data-geo="city">Santiago<\/span>/);
  assert.match(cl, /<span data-geo="place">Providencia, Región Metropolitana<\/span>/);
  assert.match(cl, /<b data-geo="price">\$4\.990<\/b>/);
  assert.match(html, /<b data-geo="price">USD 5<\/b>/);
});

test("un país sin servicio recibe la página sin cambios", () => {
  for (const country of ["MX", "PE", "CO", "AR", ""]) assert.equal(personalize(html, country), html);
});

test("los links de avisos en holachamba.com van al backend, sin seguir la redirección", async () => {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (req) => {
    seen.push(req);
    return new Response(null, { status: 302, headers: { location: "https://portal.example/aviso" } });
  };
  try {
    const request = new Request("https://holachamba.com/r/sjrr3muj6z?x=1", {
      headers: { "user-agent": "WhatsApp/2", "cf-connecting-ip": "203.0.113.7", cookie: "s=1" },
    });
    const res = await worker.fetch(request, { ASSETS: { fetch: () => assert.fail("un link no es parte de la landing") } });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://portal.example/aviso");
    assert.equal(seen[0].url, "https://chambeando.urcalab.com/r/sjrr3muj6z?x=1");
    assert.equal(seen[0].redirect, "manual");
    assert.equal(seen[0].headers.get("user-agent"), "WhatsApp/2");
    assert.equal(seen[0].headers.get("x-forwarded-for"), "203.0.113.7");
    assert.equal(seen[0].headers.get("cookie"), null);
  } finally {
    globalThis.fetch = original;
  }
});

test("los dominios de antes y www redirigen a holachamba.com, con la misma ruta", async () => {
  const env = { ASSETS: { fetch: () => assert.fail("una redirección no sirve la página") } };
  for (const [from, to] of [
    ["https://chambeando.app/", "https://holachamba.com/"],
    ["https://www.chambeando.app/terminos?utm_source=x", "https://holachamba.com/terminos?utm_source=x"],
    ["https://chambeando.urcalab.com/como-funciona", "https://holachamba.com/como-funciona"],
    ["https://www.holachamba.com/analytics", "https://holachamba.com/analytics"],
    ["http://holachamba.com/", "https://holachamba.com/"],
  ]) {
    const res = await worker.fetch(new Request(from), env);
    assert.equal(res.status, 301, from);
    assert.equal(res.headers.get("location"), to);
  }
});

test("holachamba.com sirve la portada", async () => {
  let asked;
  const env = { ASSETS: { fetch: (req) => ((asked = req.url), new Response(html, { headers: { "content-type": "text/html" } })) } };
  const res = await worker.fetch(new Request("https://holachamba.com/"), env);
  assert.equal(res.status, 200);
  assert.equal(asked, "https://holachamba.com/");
  assert.match(await res.text(), /<title>Chamba:/);
});

test("los links de avisos ya enviados con chambeando.app siguen yendo al backend", async () => {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (req) => {
    seen.push(req);
    return new Response(null, { status: 302, headers: { location: "https://portal.example/aviso" } });
  };
  try {
    const res = await worker.fetch(new Request("https://chambeando.app/r/sjrr3muj6z"), { ASSETS: { fetch: () => assert.fail("un link no es parte de la landing") } });
    assert.equal(res.headers.get("location"), "https://portal.example/aviso");
    assert.equal(seen[0].url, "https://chambeando.urcalab.com/r/sjrr3muj6z");
  } finally {
    globalThis.fetch = original;
  }
});

test("cada página de site/ tiene su ruta en chambeando.urcalab.com y un link desde la portada", async () => {
  const { readdirSync } = await import("node:fs");
  const wrangler = readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8");
  const routes = [...wrangler.matchAll(/"chambeando\.urcalab\.com(\/[^"]*)"/g)].map((m) => m[1]);
  for (const file of readdirSync(new URL("../site/", import.meta.url)).filter((f) => f.endsWith(".html"))) {
    const path = file === "index.html" ? "/" : `/${file.replace(/\.html$/, "")}`;
    assert.ok(routes.includes(path), `falta la ruta de ${file} en landing/wrangler.jsonc`);
    if (path !== "/") assert.match(html, new RegExp(`href="${path}"`), `la portada no tiene link a ${path}`);
  }
});

test("las cifras de /analytics se piden al backend", async () => {
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (req) => {
    seen.push(req);
    return new Response("{}", { headers: { "content-type": "application/json" } });
  };
  try {
    const res = await worker.fetch(new Request("https://holachamba.com/analytics.json"), { ASSETS: { fetch: () => assert.fail("no es parte de la landing") } });
    assert.equal(res.status, 200);
    assert.equal(seen[0].url, "https://chambeando.urcalab.com/analytics.json");
  } finally {
    globalThis.fetch = original;
  }
});

test("todas las páginas de site/ tienen el mismo footer, con sus mismos estilos", async () => {
  const { readdirSync } = await import("node:fs");
  const parts = (file) => {
    const page = readFileSync(new URL(`../site/${file}`, import.meta.url), "utf8");
    return [page.match(/<footer class="site">[\s\S]*?<\/footer>/)?.[0], page.match(/\/\* footer: el mismo[\s\S]*?\/\* footer: fin \*\//)?.[0]];
  };
  const [footer, css] = parts("index.html");
  assert.ok(footer && css);
  assert.match(footer, /href="\/como-funciona"/);
  assert.match(footer, /href="\/analytics"/);
  for (const file of readdirSync(new URL("../site/", import.meta.url)).filter((f) => f.endsWith(".html"))) {
    assert.deepEqual(parts(file), [footer, css], `el footer de ${file} no es el de la portada`);
  }
});

test("todas las páginas de site/ tienen el mismo navbar, con sus mismos estilos", async () => {
  const { readdirSync } = await import("node:fs");
  const parts = (file) => {
    const page = readFileSync(new URL(`../site/${file}`, import.meta.url), "utf8");
    return [page.match(/<header class="site">[\s\S]*?<\/header>/)?.[0], page.match(/\/\* navbar: el mismo[\s\S]*?\/\* navbar: fin \*\//)?.[0]];
  };
  const [navbar, css] = parts("index.html");
  assert.ok(navbar && css);
  assert.match(navbar, /class="get" href="\/app"/);
  for (const file of readdirSync(new URL("../site/", import.meta.url)).filter((f) => f.endsWith(".html"))) {
    assert.deepEqual(parts(file), [navbar, css], `el navbar de ${file} no es el de la portada`);
  }
});

test("Cómo funciona y En cifras cierran con el mismo llamado a bajar la app", () => {
  const parts = (file) => {
    const page = readFileSync(new URL(`../site/${file}`, import.meta.url), "utf8");
    return [page.match(/<section class="try"[\s\S]*?<\/section>/)?.[0], page.match(/\/\* llamado a bajar la app: el mismo[\s\S]*?\/\* llamado a bajar la app: fin \*\//)?.[0]];
  };
  const [block, css] = parts("como-funciona.html");
  assert.ok(block && css);
  assert.deepEqual(parts("analytics.html"), [block, css]);
});

test("site/ lleva a bajar la app, a las tiendas de verdad, y a nadie a hablarle por WhatsApp", async () => {
  const { readdirSync } = await import("node:fs");
  assert.match(APP_STORE, /\/id6841686265$/);
  assert.match(GOOGLE_PLAY, new RegExp(`details\\?id=${ANDROID_PACKAGE.replaceAll(".", "\\.")}$`));
  // Mientras Apple revisa la app de iPhone, ni el banner de Safari ni links al App Store: el botón dice "muy pronto".
  assert.equal(IOS_READY, false);
  assert.doesNotMatch(html, /apple-itunes-app/);
  for (const file of readdirSync(new URL("../site/", import.meta.url)).filter((f) => f.endsWith(".html"))) {
    const page = readFileSync(new URL(`../site/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(page, /wa\.me|api\.whatsapp\.com/, file);
    const stores = [...page.matchAll(/<a class="store" href="([^"]*)"/g)].map((m) => m[1]);
    for (const link of stores) assert.equal(link, GOOGLE_PLAY, `${file}: ${link}`);
    assert.doesNotMatch(page, /apps\.apple\.com/, file);
  }
  // La portada ofrece Google Play arriba y al final, donde lleva /app desde un computador o un iPhone, y al lado
  // de cada uno, el App Store "muy pronto".
  assert.deepEqual([...html.matchAll(/<a class="store" href="([^"]*)"/g)].map((m) => m[1]), [GOOGLE_PLAY, GOOGLE_PLAY]);
  assert.equal([...html.matchAll(/<span class="store soon" aria-label="App Store: muy pronto">/g)].length, 2);
  assert.match(html, /<section class="close" id="bajar">/);
});

test("holachamba.com/app lleva a la tienda del teléfono, y desde un computador (o un iPhone, hasta que esté la app) a los botones de la portada", async () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  const android = "Mozilla/5.0 (Linux; Android 14; SM-A145M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const instagram = `${iphone} Instagram 360.0.0.30.109 (iPhone14,7; iOS 18_1; es_CL)`;
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  assert.equal(storeFor(iphone), "https://holachamba.com/#bajar");
  assert.equal(storeFor(iphone, true), APP_STORE);
  assert.equal(storeFor(instagram, true), APP_STORE);
  assert.equal(storeFor(android), GOOGLE_PLAY);
  assert.equal(storeFor(mac), "https://holachamba.com/#bajar");
  assert.equal(storeFor(""), "https://holachamba.com/#bajar");
  const env = { ASSETS: { fetch: () => assert.fail("no va a los archivos") } };
  for (const path of ["/app", "/app/"]) {
    const res = await worker.fetch(new Request(`https://holachamba.com${path}`, { headers: { "user-agent": android } }), env);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), GOOGLE_PLAY);
  }
});

test("las invitaciones de la app llevan a la portada con UTM y el ref de quien comparte", async () => {
  const target = "https://holachamba.com/?utm_source=app&utm_medium=compartir&utm_campaign=chamba&utm_content=ab12cd34";
  assert.equal(invitation("/i/ab12cd34"), target);
  assert.equal(invitation("/i/ab12cd34/"), target);
  assert.equal(invitation("/i/"), null);
  assert.equal(invitation("/i/<script>"), null);
  assert.equal(invitation("/como-funciona"), null);
  const res = await worker.fetch(new Request("https://holachamba.com/i/ab12cd34"), { ASSETS: { fetch: () => assert.fail("no va a los archivos") } });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), target);
});

test("el link para entrar a la app: la abre si está instalada, y si no, muestra cómo bajarla sin guardar el token", async () => {
  const assets = { ASSETS: { fetch: () => assert.fail("no va a los archivos") } };
  const aasa = await worker.fetch(new Request("https://holachamba.com/.well-known/apple-app-site-association"), assets);
  assert.equal(aasa.headers.get("content-type"), "application/json");
  const details = (await aasa.json()).applinks.details;
  assert.deepEqual(details[0].appIDs, [IOS_APP_ID]);
  assert.equal(details[0].components[0]["/"], "/a/*");
  const links = await (await worker.fetch(new Request("https://holachamba.com/.well-known/assetlinks.json"), assets)).json();
  assert.equal(links[0].target.package_name, ANDROID_PACKAGE);
  for (const cert of links[0].target.sha256_cert_fingerprints) assert.match(cert, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

  const page = await worker.fetch(new Request("https://holachamba.com/a/AbC123_-xyz"), assets);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  assert.match(html, /details\?id=com\.holachamba\.app/);
  // Hasta que esté la app de iPhone, el botón del App Store se esconde y el iPhone lee que llega pronto.
  assert.match(html, /const iosReady = false;/);
  assert.match(html, /id="ios-pronto" hidden/);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.doesNotMatch(html, /umami/); // la analítica no ve el token
  // Otra ruta bajo /a/ no es un link.
  const other = await worker.fetch(new Request("https://holachamba.com/a/<script>"), { ASSETS: { fetch: async () => new Response("no está", { status: 404 }) } });
  assert.equal(other.status, 404);
});
