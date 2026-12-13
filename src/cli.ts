import { config } from "./config.ts";
import { runCycle, sources } from "./cycle.ts";
import { openDb } from "./db.ts";
import { localEmbedder } from "./embed.ts";
import { ingest } from "./ingest.ts";

const db = openDb(config.dbPath);
const cmd = process.argv[2];
if (cmd === "ingest") console.log(JSON.stringify(await ingest(db, localEmbedder, sources(db)), null, 2));
else if (cmd === "run") console.log(JSON.stringify(await runCycle(db, localEmbedder), null, 2));
else if (cmd === "mudanza") {
  // El aviso de una vez a quienes hablaban por WhatsApp de que Chamba ahora está solo en la app (APP_ONLY). Sin
  // --enviar solo dice a cuántos les llegaría.
  const { moveToApp, vatioSender } = await import("./notify.ts");
  console.log(JSON.stringify(await moveToApp(db, vatioSender, { dryRun: !process.argv.includes("--enviar") }), null, 2));
} else if (cmd === "iphone") {
  // El anuncio de una vez de que Chamba ya está en el App Store, a quienes hablaron por WhatsApp y no tienen la app.
  // Sin --enviar solo dice a cuántos les llegaría.
  const { announceIphone, vatioSender } = await import("./notify.ts");
  console.log(JSON.stringify(await announceIphone(db, vatioSender, { dryRun: !process.argv.includes("--enviar") }), null, 2));
} else if (cmd === "stats") {
  const { stats } = await import("./feedback.ts");
  console.log(JSON.stringify(stats(db, Number(process.argv[3]) || 7), null, 2));
} else if (cmd === "counts") {
  // Avisos activos que declara cada portal, para la lista de fuentes de la landing.
  const { JOBINT_SITES } = await import("./sources/jobint.ts");
  const { fetchJson } = await import("./sources/http.ts");
  const { readFileSync } = await import("node:fs");
  const out: Record<string, number> = {};
  for (const [key, site] of Object.entries(JOBINT_SITES)) {
    const page = (await fetchJson(`https://${site.domain}/api/avisos/searchV2?pageSize=1&page=0&sort=RECIENTES`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-site-id": site.siteId, referer: `https://${site.domain}/empleos.html` },
      body: JSON.stringify({ filtros: [] }),
    })) as { total: number };
    out[key] = page.total;
  }
  const t = (await fetchJson("https://www.trabajando.cl/api/searchjob?pagina=1&orden=FECHA_PUBLICACION")) as { cantidadRegistros: number };
  out.trabajando = t.cantidadRegistros;
  const b = (await fetchJson("https://www.bne.gob.cl/api/ofertas/busqueda?page=0&size=1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  })) as { totalElements: number };
  out.bne = b.totalElements;
  // Chiletrabajos dice cuántos avisos tiene al comienzo de su listado ("Se han encontrado N trabajos").
  const { parseListing } = await import("./sources/chiletrabajos.ts");
  const { fetchText: getHtml } = await import("./sources/http.ts");
  out.chiletrabajos = parseListing(await getHtml("https://www.chiletrabajos.cl/encuentra-un-empleo")).total ?? Number.NaN;
  // Empleos Públicos: las convocatorias abiertas con ficha en el portal (el total del listado suma las de otros sitios).
  const { listingUrl: epListing, toListed } = await import("./sources/empleospublicos.ts");
  const ep = (await fetchJson(epListing(1))) as { data: unknown[] };
  out.empleospublicos = ep.data.map(toListed).filter(Boolean).length;
  // Magneto trae el total de avisos en el payload de su buscador ("cupos" es otra cosa: vacantes por aviso).
  const { rscPayload } = await import("./sources/magneto.ts");
  const m = rscPayload(await getHtml("https://www.magneto365.com/co/trabajos/buscar"));
  out.magneto = Number(/"totalRows":(\d+)/.exec(m)?.[1] ?? Number.NaN);
  // Get on Board no da el total: se cuentan los avisos de su listado de cada país abierto.
  const { getonboard } = await import("./sources/getonboard.ts");
  const { ENABLED_COUNTRIES } = await import("./text.ts");
  for (const c of ENABLED_COUNTRIES) {
    out[`getonboard-${c.toLowerCase()}`] = (await getonboard(c)({ maxPages: 50, isKnown: () => false })).jobs.length;
  }
  // Los portales que nos dan su feed: los avisos vigentes que trae.
  const { FEEDS, feed } = await import("./sources/feed.ts");
  for (const key of Object.keys(FEEDS)) {
    out[key] = (await feed(key, { maxNew: Number.POSITIVE_INFINITY })({ maxPages: 1, isKnown: () => false })).listed!.length;
  }
  // Computrabajo: la suma de sus páginas de región, al momento de generar el archivo de regiones.
  const regions = JSON.parse(readFileSync(new URL("./sources/computrabajo-regions.json", import.meta.url), "utf8"));
  for (const [cc, site] of Object.entries(regions) as Array<[string, { regions: Array<{ count: number }> }]>) {
    out[`computrabajo-${cc}`] = site.regions.reduce((s, r) => s + r.count, 0);
  }
  console.log(JSON.stringify(out, null, 2));
} else {
  console.error("uso: node src/cli.ts ingest|run|counts|stats [días]");
  process.exit(1);
}
