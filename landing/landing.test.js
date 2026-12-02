import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import worker, { ANDROID_PACKAGE, IOS_APP_ID, invitation, personalize } from "./src/index.js";

const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
const order = (h) => [...h.matchAll(/<tr data-country="(\w+)">/g)].map((m) => m[1]);

test("la portada pone primero el país del visitante y usa su ciudad", () => {
  assert.deepEqual(order(html), ["CL", "MX", "PE", "CO"]);
  const pe = personalize(html, "PE");
  assert.deepEqual(order(pe), ["PE", "CL", "MX", "CO"]);
  assert.match(pe, /<span data-geo="city">Lima<\/span>/);
  assert.match(pe, /<span data-geo="place">Miraflores, Lima<\/span>/);
  assert.match(pe, /<b data-geo="price">S\/ 16\.90<\/b>/);
  assert.match(personalize(html, "CL"), /<b data-geo="price">\$4\.990<\/b>/);
  assert.match(html, /<b data-geo="price">USD 5<\/b>/);
  assert.match(personalize(html, "CO"), /<b data-geo="price">\$16\.900 COP<\/b>/);
  assert.match(personalize(html, "MX"), /<b data-geo="price">\$99 MXN<\/b>/);
  assert.equal(personalize(html, "CL").length > 0, true);
  assert.deepEqual(order(personalize(html, "CO")), ["CO", "CL", "MX", "PE"]);
});

test("un país sin servicio recibe la página sin cambios", () => {
  assert.equal(personalize(html, "AR"), html);
  assert.equal(personalize(html, ""), html);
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
  assert.match(await res.text(), /<title>Hola Chamba/);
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
  assert.match(navbar, /class="wa" href="https:\/\/wa\.me\//);
  for (const file of readdirSync(new URL("../site/", import.meta.url)).filter((f) => f.endsWith(".html"))) {
    assert.deepEqual(parts(file), [navbar, css], `el navbar de ${file} no es el de la portada`);
  }
});

test("Cómo funciona y En cifras cierran con el mismo llamado a WhatsApp", () => {
  const parts = (file) => {
    const page = readFileSync(new URL(`../site/${file}`, import.meta.url), "utf8");
    return [page.match(/<section class="try"[\s\S]*?<\/section>/)?.[0], page.match(/\/\* llamado a WhatsApp: el mismo[\s\S]*?\/\* llamado a WhatsApp: fin \*\//)?.[0]];
  };
  const [block, css] = parts("como-funciona.html");
  assert.ok(block && css);
  assert.deepEqual(parts("analytics.html"), [block, css]);
});

test("los links a WhatsApp de site/ van al número de la portada, con su primer mensaje", async () => {
  const { readdirSync } = await import("node:fs");
  const number = html.match(/const WHATSAPP_NUMBER = "(\d+)";/)[1];
  const message = html.match(/const FIRST_MESSAGE = "([^"]+)";/)[1];
  const expected = `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
  for (const file of readdirSync(new URL("../site/", import.meta.url)).filter((f) => f.endsWith(".html"))) {
    const page = readFileSync(new URL(`../site/${file}`, import.meta.url), "utf8");
    const links = [...page.matchAll(/href="(https:\/\/wa\.me\/[^"]*)"/g)].map((m) => m[1]);
    assert.ok(links.length > 0, `${file} no tiene link a WhatsApp`);
    for (const link of links) assert.equal(link, expected, file);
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
  assert.match(html, /apps\.apple\.com\/app\/id6841686265/);
  assert.match(html, /details\?id=com\.holachamba\.app/);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.doesNotMatch(html, /umami/); // la analítica no ve el token
  // Otra ruta bajo /a/ no es un link.
  const other = await worker.fetch(new Request("https://holachamba.com/a/<script>"), { ASSETS: { fetch: async () => new Response("no está", { status: 404 }) } });
  assert.equal(other.status, 404);
});
