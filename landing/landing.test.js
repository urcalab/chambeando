import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import worker, { personalize } from "./src/index.js";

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

test("los links de avisos en chambeando.app van al backend, sin seguir la redirección", async () => {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (req) => {
    seen.push(req);
    return new Response(null, { status: 302, headers: { location: "https://portal.example/aviso" } });
  };
  try {
    const request = new Request("https://chambeando.app/r/sjrr3muj6z?x=1", {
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
    const res = await worker.fetch(new Request("https://chambeando.app/analytics.json"), { ASSETS: { fetch: () => assert.fail("no es parte de la landing") } });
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
