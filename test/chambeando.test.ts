import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../src/config.ts";
import { closeJob, fromBlob, getUser, now, openDb, pauseUser, toBlob } from "../src/db.ts";
import { linkToken, recordClick, stats } from "../src/feedback.ts";
import { createAdmin, maskPhone, phoneId } from "../src/admin.ts";
import { ANALYTICS_DAYS, publicStats } from "../src/analytics.ts";
import { createApp, firstRunIn } from "../src/server.ts";
import type { AddressInfo } from "node:net";
import { companyKey, dedupeKey, differentSalary, ingest, localityOf, SAME_AD_WORDS, sameLocality, sharedWords } from "../src/ingest.ts";
import { newRegions, sources } from "../src/cycle.ts";
import type { Embedder } from "../src/embed.ts";
import { buildPrompt, modelJudge, openRouter, parseVerdicts, type Judge } from "../src/llm.ts";
import { elsewhere, fillRoleVectors, JUDGE_MIN_HISTORY, judgeCutoff, matchAll, passesFilters, queriesOf, rank, sameAd } from "../src/match.ts";
import { excludedTags, extractFacts, parseFacts, type JobFacts } from "../src/facts.ts";
import { announceIphone, canMessageNow, countryPauseText, IPHONE_TEMPLATE_BODY, formatMessage, markSent, moveToApp, NO_APP_CHAT, notifyAll, PAUSE_TEXT, salaryLine, syncCountries, templateParams, templateTitle, WELCOME_NO_JOBS, WELCOME_TEXT, type Replied, type Sender } from "../src/notify.ts";
import { computrabajo, computrabajoOpen, parseListing, regionsFor, toJob as computrabajoJob } from "../src/sources/computrabajo.ts";
import { HttpError, retryable, withRetries, type Probe, type ProbeOptions } from "../src/sources/http.ts";
import { availableIn, getonboard, toJob as getonboardJob } from "../src/sources/getonboard.ts";
import { jobintOpen, parseJobintDate, toJob as jobintJob } from "../src/sources/jobint.ts";
import { toJob as trabajandoJob, trabajandoOpen } from "../src/sources/trabajando.ts";
import { bne, bneOpen, salaryOf, toJob as bneJob } from "../src/sources/bne.ts";
import { magneto, magnetoOpen, listingUrl as magnetoUrl, parsePage as magnetoPage, toJob as magnetoJob } from "../src/sources/magneto.ts";
import { chiletrabajos, chiletrabajosOpen, listingUrl, parseListing as chiletrabajosListing, toJob as chiletrabajosJob } from "../src/sources/chiletrabajos.ts";
import { empleospublicos, fichaUrl, isClosed, jornadaOf, salaryOf as epSalary, sourceIdOf, toJob as epJob, toListed } from "../src/sources/empleospublicos.ts";
import type { NewJob } from "../src/sources/types.ts";
import { decodeFeed, feed, FEEDS, feedDate, feedSalary, parseFeed, toJob as feedJob, withUtm } from "../src/sources/feed.ts";
import type { JobKind, Modality } from "../src/text.ts";
import { appOnlyReply, createTools } from "../src/tools.ts";
import { checkLiveness, dueJobs, liveChecks, PENDING_EVERY_HOURS, PENDING_PER_USER, type Check } from "../src/liveness.ts";
import { vatioIdentify } from "../src/app.ts";
import { redeemAppLink } from "../src/links.ts";
import { apnsSender, fcmSender, routedPush } from "../src/push.ts";
import { countryOfPhone, decodeEntities, jobKind, localNow, modalityOf, normalizePhone, publishedAgo, regionKey, regionOf } from "../src/text.ts";

test("regionKey reconoce los formatos de los dos portales", () => {
  assert.equal(regionKey("Providencia, Región Metropolitana"), "metropolitana");
  assert.equal(regionKey("Constitución, Región VII"), "maule");
  assert.equal(regionKey("Provincia de Antofagasta, Región II"), "antofagasta");
  assert.equal(regionKey("Santiago, Metropolitana de Santiago"), "metropolitana");
  assert.equal(regionKey("Rancagua, Lib. Gral. Bdo. O'Higgins"), "ohiggins");
  assert.equal(regionKey("Chillán, Ñuble"), "nuble");
  assert.equal(regionKey("Biobío"), "biobio");
  assert.equal(regionKey("los-rios"), "los-rios");
  assert.equal(regionKey("Madrid, Extranjero"), null);
  assert.equal(regionKey(null), null);
});

test("país por código del número y región fuera de Chile", () => {
  assert.equal(countryOfPhone("+56911112222"), "CL");
  assert.equal(countryOfPhone("+51987654321"), "PE");
  // Un país de Latinoamérica sin abrir también se reconoce: quien escribe desde ahí queda en la lista de espera.
  assert.equal(countryOfPhone("+5491122223333"), "AR");
  assert.equal(countryOfPhone("+5215512345678"), "MX");
  assert.equal(countryOfPhone("+593991234567"), "EC");
  assert.equal(countryOfPhone("+5511912345678"), null);
  assert.equal(regionOf("PE", "Cercado De Lima, Lima"), "lima");
  assert.equal(regionOf("MX", "Churubusco, Distrito Federal"), "ciudad de mexico");
  assert.equal(regionOf("MX", "Ciudad de México DF"), "ciudad de mexico");
  assert.equal(regionOf("MX", "CDMX"), "ciudad de mexico");
  assert.equal(regionOf("MX", "Estado de México"), "estado de mexico");
  assert.equal(regionOf("CL", "Constitución, Región VII"), "maule");
});

test("jobKind lee la jornada de los tres portales y las prácticas por el título", () => {
  assert.equal(jobKind("Full-time", "Contador"), "full_time");
  assert.equal(jobKind("FULL_TIME", "Contador"), "full_time");
  assert.equal(jobKind("Jornada Completa", "Contador"), "full_time");
  assert.equal(jobKind("Part Time", "Vendedor"), "part_time");
  assert.equal(jobKind("Por Horas", "Vendedor"), "part_time");
  // Indeed escribe la jornada pegada.
  assert.equal(jobKind("fulltime", "Contador"), "full_time");
  assert.equal(jobKind("parttime", "Vendedor"), "part_time");
  assert.equal(jobKind("Práctica", "Diseño"), "practica");
  assert.equal(jobKind("Full-time", "Practicante de Marketing"), "practica");
  assert.equal(jobKind("FULL_TIME", "Becario de sistemas"), "practica");
  assert.equal(jobKind(null, "Contador"), null);
  // "Buenas prácticas" en el título no lo convierte en una práctica.
  assert.equal(jobKind("Full-time", "Jefe de buenas practicas"), "full_time");
});

test("modalityOf", () => {
  assert.equal(modalityOf("Híbrido"), "hibrido");
  assert.equal(modalityOf("Mixta (Teletrabajo + Presencial)"), "hibrido");
  assert.equal(modalityOf("Teletrabajo"), "remoto");
  assert.equal(modalityOf("Jornada Completa"), null);
});

test("normalizePhone deja el mismo número con la misma clave", () => {
  assert.equal(normalizePhone("+56 9 1111 2222"), "+56911112222");
  assert.equal(normalizePhone("56911112222"), "+56911112222");
});

test("Laborum: convierte un aviso y descarta uno sin título", () => {
  assert.equal(parseJobintDate("20-11-2026 21:28:25"), "2026-11-20 21:28");
  const aviso = {
    id: 1118672242,
    titulo: "Técnico Educador Peluquería",
    detalle: "<p>Hola</p><p>Mundo</p>",
    empresa: "Confidencial",
    localizacion: "Providencia, Región Metropolitana",
    modalidadTrabajo: "Presencial",
    tipoTrabajo: "Full-time",
    fechaHoraPublicacion: "20-11-2026 21:28:25",
  };
  const job = jobintJob(aviso, "laborum");
  assert.equal(job?.id, "laborum:1118672242");
  assert.equal(job?.country, "CL");
  assert.equal(job?.url, "https://www.laborum.cl/empleos/tecnico-educador-peluqueria-1118672242.html");
  assert.equal(job?.company, null);
  assert.equal(job?.region, "metropolitana");
  assert.equal(job?.description, "Hola\nMundo");
  assert.equal(jobintJob({ id: 1 }, "laborum"), null);
  // El mismo formato en otro país: otro dominio, otro país y la provincia como región.
  const ar = jobintJob({ ...aviso, localizacion: "Canning, Buenos Aires" }, "bumeran-ar");
  assert.equal(ar?.id, "bumeran-ar:1118672242");
  assert.equal(ar?.country, "AR");
  assert.equal(ar?.source, "bumeran");
  assert.equal(ar?.region, "buenos aires");
  assert.match(ar!.url, /^https:\/\/www\.bumeran\.com\.ar\/empleos\//);
});

test("Trabajando: usa el detalle si viene y el listado si no", () => {
  const listed = {
    idOferta: 6152976,
    nombreCargo: "Analista de Cumplimiento",
    nombreEmpresa: "Fondo Esperanza",
    ubicacion: "Santiago, Metropolitana de Santiago",
    nombreJornada: "Jornada Completa",
    fechaPublicacion: "2026-11-20 22:27",
    descripcionOferta: "Extracto...",
  };
  const full = trabajandoJob(listed, {
    slug: "6152976-analista-de-cumplimiento",
    descripcionOferta: "<p>Completa</p>",
    mostrarSueldo: true,
    sueldo: 1100000,
    nombreJornada: "Mixta (Teletrabajo + Presencial)",
    ubicacion: { nombreRegion: "Metropolitana de Santiago", nombreComuna: "Santiago" },
  });
  assert.equal(full?.salary, 1100000);
  assert.equal(full?.modality, "hibrido");
  assert.equal(full?.description, "Completa");
  const bare = trabajandoJob(listed, null);
  assert.equal(bare?.url, "https://www.trabajando.cl/trabajo/6152976-analista-de-cumplimiento");
  assert.equal(bare?.description, "Extracto...");
  assert.equal(bare?.salary, null);
  // Sueldo oculto por la empresa: no se guarda.
  assert.equal(trabajandoJob(listed, { mostrarSueldo: false, sueldo: 5 })?.salary, null);
});

test("Computrabajo: lee el listado HTML y el JSON-LD del aviso", () => {
  const listing = `<div><article class="box_offer" data-id='74C2C0B04F7E027161373E686DCF3405' id="x">
    <h2><a class="js-o-link fc_base" href="/ofertas-de-trabajo/oferta-de-trabajo-de-asesor-74C2C0B04F7E027161373E686DCF3405#lc=ListOffers-Score-0">
      Asesor / Atenci&#xF3;n al cliente </a></h2></article><article class="otro"><p>sin enlace</p></article></div>`;
  const items = parseListing(listing);
  assert.deepEqual(items, [{
    id: "74C2C0B04F7E027161373E686DCF3405",
    path: "/ofertas-de-trabajo/oferta-de-trabajo-de-asesor-74C2C0B04F7E027161373E686DCF3405",
    title: "Asesor / Atención al cliente",
  }]);
  const detail = `<script type="application/ld+json">{"@type":"BreadcrumbList"}</script>
    <script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      description: "Funciones:<br/>Atenci&#243;n al cliente",
      datePosted: "2026-11-21",
      employmentType: "FULL_TIME",
      jobLocation: { address: { addressLocality: "Sincelejo", addressRegion: "Sincelejo" } },
      baseSalary: { value: { value: 3000000, unitText: "MONTH" } },
      hiringOrganization: { name: "ACTIVOS S A S" },
    })}</script>`;
  const job = computrabajoJob("computrabajo-co", "Sucre", items[0]!, detail);
  assert.equal(job?.id, "computrabajo-co:74C2C0B04F7E027161373E686DCF3405");
  assert.equal(job?.country, "CO");
  assert.equal(job?.region, "sucre");
  assert.equal(job?.location, "Sincelejo");
  assert.equal(job?.salary, 3000000);
  assert.equal(job?.description, "Funciones:\nAtención al cliente");
  assert.match(job!.url, /^https:\/\/co\.computrabajo\.com\/ofertas-de-trabajo\//);
  assert.equal(computrabajoJob("computrabajo-co", "Sucre", items[0]!, "<html>sin datos</html>"), null);
  // Sin JSON-LD, el aviso entra con lo que trae el HTML.
  const plain = `<h1>Asesor</h1><p class="fs16">Importante empresa del sector - Santa Marta, Magdalena</p>
    <div class="mb40" div-link="oferta"><div class="mbB"><span>A convenir</span></div><p class="mbB">Ruta de ventas.<br />Lunes a s&#xE1;bado</p></div>`;
  const fromHtml = computrabajoJob("computrabajo-co", "Magdalena", items[0]!, plain);
  assert.equal(fromHtml?.description, "Ruta de ventas.\nLunes a sábado");
  assert.equal(fromHtml?.company, null);
  assert.equal(fromHtml?.location, "Santa Marta, Magdalena");
  assert.equal(fromHtml?.region, "magdalena");
  // Un href con entidades no se corta en el "#" de la entidad.
  const odd = parseListing(`<article data-id='AAAAAAAAAAAAAAAA1234'><a class="js-o-link" href="/ofertas-de-trabajo/oferta-348807&#x2B;bogot&#xE1;-AAAA#lc=x">T</a></article>`);
  assert.equal(odd[0]?.path, "/ofertas-de-trabajo/oferta-348807+bogot%C3%A1-AAAA");
  assert.equal(computrabajoJob("computrabajo-co", "Bogotá, D.C.", items[0]!, detail)?.region, "bogota");
  // En Chile la región de Computrabajo cae en la misma clave que la de Laborum y Trabajando.
  assert.equal(computrabajoJob("computrabajo-cl", "R.Metropolitana", items[0]!, detail)?.region, "metropolitana");
  assert.equal(computrabajoJob("computrabajo-mx", "Nuevo León", items[0]!, detail)?.region, "nuevo leon");
  assert.equal(regionOf("CO", "Bogotá, D.C."), "bogota");
  assert.equal(countryOfPhone("+573001234567"), "CO");
});

test("passesFilters solo descarta por lo que el aviso dice", () => {
  const user = { regions: ["metropolitana"], modalities: [], modality_regions: {}, min_salary: 900000, exclude: ["call center"], job_kinds: [] as JobKind[], first_job: null, localities: [] };
  const job = { title: "Contador", region: "metropolitana", modality: null, salary: null, job_type: null as string | null };
  assert.equal(passesFilters(user, job), true);
  assert.equal(passesFilters(user, { ...job, region: "biobio" }), false);
  assert.equal(passesFilters(user, { ...job, region: "biobio", modality: "remoto" }), true);
  assert.equal(passesFilters(user, { ...job, region: null }), true);
  assert.equal(passesFilters(user, { ...job, salary: 600000 }), false);
  assert.equal(passesFilters(user, { ...job, title: "Ejecutivo Call Center" }), false);
  assert.equal(passesFilters({ ...user, modalities: ["remoto"] }, { ...job, modality: "presencial" }), false);
  // Presencial incluye híbrido; solo remoto no.
  assert.equal(passesFilters({ ...user, modalities: ["presencial", "remoto"] }, { ...job, modality: "hibrido" }), true);
  assert.equal(passesFilters({ ...user, modalities: ["remoto"] }, { ...job, modality: "hibrido" }), false);
  // Tipo de trabajo: quien busca práctica no recibe empleos de jornada completa, y al revés.
  const intern = { ...user, job_kinds: ["practica"] as JobKind[] };
  assert.equal(passesFilters(intern, { ...job, job_type: "Full-time" }), false);
  assert.equal(passesFilters(intern, { ...job, title: "Práctica contabilidad", job_type: "Full-time" }), true);
  assert.equal(passesFilters(intern, job), true);
  assert.equal(passesFilters({ ...user, job_kinds: ["full_time", "part_time"] }, { ...job, title: "Practicante de finanzas" }), false);
});

test("solo_en: presencial en Talca, híbrido en Santiago o remoto", async () => {
  // Felipe pidió eso y le llegó un aviso presencial en Providencia (chambeando, 2026-11-24).
  const felipe = {
    regions: ["maule", "metropolitana"], modalities: ["presencial", "hibrido", "remoto"] as Modality[],
    modality_regions: { presencial: ["maule"] }, min_salary: null, exclude: [], job_kinds: [] as JobKind[], first_job: null, localities: [],
  };
  const job = { title: "Jefe de marketing", region: "metropolitana", modality: "presencial" as Modality | null, salary: null, job_type: null };
  assert.equal(passesFilters(felipe, job), false);
  assert.equal(passesFilters(felipe, { ...job, region: "maule" }), true);
  assert.equal(passesFilters(felipe, { ...job, modality: "hibrido" }), true);
  assert.equal(passesFilters(felipe, { ...job, region: "biobio", modality: "remoto" }), true);
  // Sin modalidad informada no se descarta.
  assert.equal(passesFilters(felipe, { ...job, modality: null }), true);
  // Si no pidió híbrido aparte, el híbrido sigue al presencial.
  const onSite = { ...felipe, modalities: ["presencial", "remoto"] as Modality[] };
  assert.equal(passesFilters(onSite, { ...job, modality: "hibrido" }), false);
  assert.equal(passesFilters(onSite, { ...job, region: "maule", modality: "hibrido" }), true);

  // Por la herramienta: guarda la región como clave, la suma a sus regiones y se conserva si no viene.
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56977778888";
  const saved = await tools.guardar_preferencias({
    phone, resumen: "jefe de marketing", regiones: ["Región Metropolitana"],
    modalidades: ["presencial", "hibrido", "remoto"], solo_en: { presencial: ["Maule"] },
  });
  assert.deepEqual(saved.preferencias.solo_en, { presencial: ["maule"] });
  assert.deepEqual(saved.preferencias.regiones.sort(), ["maule", "metropolitana"]);
  await tools.guardar_preferencias({ phone, cargos: ["jefe de marketing"] });
  assert.deepEqual((await tools.ver_perfil({ phone })).preferencias.solo_en, { presencial: ["maule"] });
  // Una lista vacía la quita.
  await tools.guardar_preferencias({ phone, solo_en: { presencial: [] } });
  assert.deepEqual((await tools.ver_perfil({ phone })).preferencias.solo_en, {});
});

test("comunas: se guardan, se conservan, una lista vacía las quita y el juez las recibe", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56977770001";
  const saved = await tools.guardar_preferencias({ phone, resumen: "psicóloga", regiones: ["Valparaíso"], comunas: ["Viña del Mar", "Concón"] });
  assert.deepEqual(saved.preferencias.comunas, ["Viña del Mar", "Concón"]);
  await tools.guardar_preferencias({ phone, cargos: ["psicóloga"] });
  const user = (await import("../src/db.ts")).getUser(db, phone)!;
  assert.deepEqual(user.localities, ["Viña del Mar", "Concón"]);
  assert.match(buildPrompt(user, [], []), /Comunas o ciudades donde puede ir a trabajar: Viña del Mar, Concón/);
  await tools.guardar_preferencias({ phone, comunas: [] });
  const wide = (await import("../src/db.ts")).getUser(db, phone)!;
  assert.deepEqual(wide.localities, []);
  // Sin comunas, el juez sabe que le sirve toda la región.
  assert.doesNotMatch(buildPrompt(wide, [], []), /Comunas o ciudades donde/);
  assert.match(buildPrompt(wide, [], []), /Si no nombró comunas ni ciudades, le sirve cualquier lugar de sus regiones/);
});

test("vaciar: quita listas y el sueldo mínimo, porque Vatio no manda una lista vacía ni un null", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56977770002";
  await tools.guardar_preferencias({
    phone, resumen: "bodeguero", regiones: ["Valparaíso"], comunas: ["Viña del Mar"], excluir: ["turnos 7x7"],
    tipos: ["full_time"], sueldo_minimo: 600000,
  });
  const saved = await tools.guardar_preferencias({ phone, vaciar: ["comunas", "regiones", "excluir", "sueldo_minimo"] });
  assert.deepEqual(
    [saved.preferencias.comunas, saved.preferencias.regiones, saved.preferencias.excluir, saved.preferencias.sueldo_minimo, saved.preferencias.tipos],
    [[], [], [], null, ["full_time"]],
  );
  // Si además manda la lista con datos, valen esos.
  const both = await tools.guardar_preferencias({ phone, comunas: ["Quilpué"], vaciar: ["comunas", "tipos"] });
  assert.deepEqual([both.preferencias.comunas, both.preferencias.tipos], [["Quilpué"], []]);
});

test("parseVerdicts tolera texto alrededor del JSON y avisos que faltan", () => {
  const v = parseVerdicts('Claro:\n```json\n{"avisos":[{"n":2,"sirve":true,"motivo":"calza"}]}\n```', 3);
  assert.deepEqual(v.map((x) => x.ok), [false, true, false]);
  assert.throws(() => parseVerdicts("no sé", 1));
});

// Embeddings de mentira: un eje por palabra clave, para que el orden sea predecible.
const AXES = ["contador", "enfermera", "vendedor"];
const fakeEmbed: Embedder = async (texts) =>
  texts.map((t) => {
    const v = new Float32Array(AXES.map((a) => (t.toLowerCase().includes(a) ? 1 : 0.01)));
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
  });

async function addJob(db: ReturnType<typeof openDb>, over: Partial<NewJob> & { id: string; title: string }, seenAt = now()) {
  const country = over.country ?? "CL";
  const [vec] = await fakeEmbed([over.title], "passage");
  db.prepare(
    `INSERT INTO jobs (id, source, source_id, country, url, title, company, location, region, modality, job_type, salary,
                       description, published_at, first_seen_at, embedding)
     VALUES (?, 'laborum', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?)`,
  ).run(
    over.id, over.id, country, `https://x/${over.id}`, over.title, over.company ?? null, over.location ?? null,
    over.region === undefined ? (country === "CL" ? "metropolitana" : null) : over.region, over.modality ?? null, over.job_type ?? null, over.salary ?? null, seenAt, toBlob(vec!),
  );
}

const approveAll: Judge = async (_u, _p, jobs) => jobs.map(() => ({ ok: true, reason: "" }));

test("se busca con un vector por cargo, y con el del perfil entero solo si no dijo cargos", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "c", title: "Contador general" });
  await addJob(db, { id: "v", title: "Vendedor de tienda" });
  await addJob(db, { id: "e", title: "Enfermera de turno" });
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56911110010";
  // El resumen nombra los tres rubros: el vector del perfil entero queda a la misma distancia de los tres avisos.
  await tools.guardar_preferencias({ phone, resumen: "contador, vendedor o enfermera, lo que salga", cargos: ["contador", "vendedor"] });
  const row = db.prepare("SELECT embedding, role_embeddings FROM users WHERE phone = ?").get(phone) as any;
  const queries = queriesOf(row);
  assert.equal(queries.length, 2);
  const user = (await import("../src/db.ts")).getUser(db, phone)!;
  // Con un vector por cargo, los dos avisos de sus cargos le ganan al que solo nombra el resumen.
  assert.deepEqual(rank(db, user, queries, { limit: 2, skipStatuses: [] }).map((s) => s.job.id).sort(), ["c", "v"]);
  assert.ok(rank(db, user, queries, { limit: 3, skipStatuses: [] })[0]!.score > 0.99);
  // Con el perfil entero, los tres empatan.
  const flat = rank(db, user, [fromBlob(row.embedding)], { limit: 3, skipStatuses: [] }).map((s) => s.score);
  assert.ok(Math.max(...flat) - Math.min(...flat) < 1e-6);

  // Un perfil guardado antes de que existieran los vectores por cargo los recibe en la corrida; uno sin cargos no
  // tiene nada que calcular y se busca solo con el perfil entero.
  db.prepare("UPDATE users SET role_embeddings = NULL").run();
  await tools.guardar_preferencias({ phone: "+56911110011", resumen: "busco de vendedor" });
  db.prepare("UPDATE users SET role_embeddings = NULL WHERE phone = ?").run("+56911110011");
  assert.equal(await fillRoleVectors(db, fakeEmbed), 1);
  assert.equal(queriesOf(db.prepare("SELECT embedding, role_embeddings FROM users WHERE phone = ?").get(phone) as any).length, 2);
  assert.equal(queriesOf(db.prepare("SELECT embedding, role_embeddings FROM users WHERE phone = ?").get("+56911110011") as any).length, 1);
  assert.equal(await fillRoleVectors(db, fakeEmbed), 0);
});

test("un aviso publicado hace más de un mes no se manda; uno sin fecha, sí", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "viejo", title: "Contador general", company: "A" });
  await addJob(db, { id: "mes", title: "Contador general", company: "B" });
  await addJob(db, { id: "nuevo", title: "Contador general", company: "C" });
  await addJob(db, { id: "sin-fecha", title: "Contador general", company: "D" });
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  db.prepare("UPDATE jobs SET published_at = ? WHERE id = 'viejo'").run(day(40));
  db.prepare("UPDATE jobs SET published_at = ? WHERE id = 'mes'").run(day(29));
  db.prepare("UPDATE jobs SET published_at = ? WHERE id = 'nuevo'").run(day(0));
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56911110012";
  await tools.guardar_preferencias({ phone, resumen: "contador", cargos: ["contador"] });
  const user = (await import("../src/db.ts")).getUser(db, phone)!;
  const queries = queriesOf(db.prepare("SELECT embedding, role_embeddings FROM users WHERE phone = ?").get(phone) as any);
  const ids = rank(db, user, queries, { limit: 10, skipStatuses: [] }).map((s) => s.job.id).sort();
  assert.deepEqual(ids, ["mes", "nuevo", "sin-fecha"]);

  // El corte va en la consulta, con la fecha del país: 30 días justos todavía sirve, 31 no. Una fecha que no empieza
  // como ISO no se puede comparar y no descarta, como en daysSincePublished.
  const today = Date.parse(`${localNow("CL").date}T00:00:00Z`);
  const local = (ago: number) => new Date(today - ago * 86_400_000).toISOString().slice(0, 10);
  await addJob(db, { id: "treinta", title: "Contador general", company: "E" });
  await addJob(db, { id: "treinta-y-uno", title: "Contador general", company: "F" });
  await addJob(db, { id: "raro", title: "Contador general", company: "G" });
  db.prepare("UPDATE jobs SET published_at = ? WHERE id = 'treinta'").run(`${local(30)} 23:59`);
  db.prepare("UPDATE jobs SET published_at = ? WHERE id = 'treinta-y-uno'").run(`${local(31)}T12:00:00.000Z`);
  db.prepare("UPDATE jobs SET published_at = 'hace 3 días', description = 'Buscamos contador' WHERE id = 'raro'").run();
  const found = rank(db, user, queries, { limit: 10, skipStatuses: [] });
  assert.deepEqual(found.map((s) => s.job.id).sort(), ["mes", "nuevo", "raro", "sin-fecha", "treinta"]);
  // La descripción se lee al final, solo de los que se entregan.
  assert.equal(found.find((s) => s.job.id === "raro")!.job.description, "Buscamos contador");
  assert.ok(!("embedding" in found[0]!.job));
});

test("el juez sabe cuándo solo le sirve remoto, y la plantilla corta el cargo donde termina una parte", () => {
  const user = {
    country: "CL", summary: "ventas", studies: null, first_job: null, job_kinds: [], roles: [], regions: [],
    modalities: ["remoto"], modality_regions: {}, localities: [], min_salary: null, exclude: [],
  } as any;
  assert.match(buildPrompt(user, [], []), /Modalidad: solo remoto/);
  assert.match(buildPrompt(user, [], []), /salvo si solo le sirve remoto/);
  assert.doesNotMatch(buildPrompt({ ...user, modalities: ["presencial", "remoto"] }, [], []), /solo remoto/);
  assert.equal(
    templateTitle("Software Engineer Full Stack (.NET Core / React)  para empresa Retail en Las Condes"),
    "Software Engineer Full Stack (.NET Core / React) para empresa Retail",
  );
  assert.equal(templateTitle("Analista de Gestión Documental y Procedimientos Jr."), "Analista de Gestión Documental y Procedimientos Jr");
  assert.equal(templateTitle("Ingeniero de Software ".repeat(6)).length <= 81, true);
});

test("lo que sale al buscar guarda por qué: el motivo del modelo, o que salió sin revisión", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "a", title: "Contador general" });
  const reasonOf = (phone: string) =>
    (db.prepare("SELECT reason, score FROM deliveries WHERE phone = ? AND job_id = 'a'").get(phone) as { reason: string; score: number | null });

  const judged = createTools(db, fakeEmbed, async (_u, _p, jobs) => jobs.map(() => ({ ok: true, reason: "calza con contador" })));
  await judged.guardar_preferencias({ phone: "+56911110001", resumen: "busco de contador" });
  assert.equal(reasonOf("+56911110001").reason, "calza con contador");
  assert.ok(reasonOf("+56911110001").score !== null);

  const broken = createTools(db, fakeEmbed, async () => {
    throw new Error("se cayó");
  });
  const saved = await broken.guardar_preferencias({ phone: "+56911110002", resumen: "busco de contador" });
  assert.deepEqual(saved.avisos.map((a) => a.id), ["a"]);
  assert.equal(reasonOf("+56911110002").reason, "sin revisión: el modelo falló");

  await createTools(db, fakeEmbed, null).guardar_preferencias({ phone: "+56911110003", resumen: "busco de contador" });
  assert.equal(reasonOf("+56911110003").reason, "sin revisión: no hay modelo");
});

test("con la persona esperando, el juez tiene lo que le queda a la herramienta, y guardar el perfil también cuenta", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "a", title: "Contador general" });
  let budget = 0;
  const judge: Judge = async (_u, _p, jobs, opts) => {
    budget = opts?.budgetMs ?? 0;
    return jobs.map(() => ({ ok: true, reason: "calza" }));
  };
  // El modelo de embeddings, ocupado con la corrida de la hora: guardar el perfil espera su turno.
  const busyEmbed: Embedder = async (texts, kind) => {
    await new Promise((r) => setTimeout(r, 200));
    return fakeEmbed(texts, kind);
  };
  await createTools(db, busyEmbed, judge).guardar_preferencias({ phone: "+56911110004", resumen: "busco de contador" });
  assert.ok(budget <= config.llm.interactiveBudgetMs - 200 && budget > config.llm.interactiveBudgetMs - 2_000, `le quedaban ${budget} ms`);
});

test("flujo completo: registro, match de avisos nuevos, envío, opinión y borrado", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "a", title: "Contador general" });
  await addJob(db, { id: "b", title: "Enfermera clínica" });
  await addJob(db, { id: "c", title: "Contador senior", region: "biobio" });
  const tools = createTools(db, fakeEmbed, async (_u, _p, jobs) =>
    jobs.map((j) => ({ ok: j.title.includes("Contador"), reason: "" })),
  );
  const phone = "+56911112222";

  await assert.rejects(tools.buscar_avisos({ phone }), /todavía no ha dicho/);

  const saved = await tools.guardar_preferencias({ phone, resumen: "busco de contador", regiones: ["Región Metropolitana"] });
  assert.equal(saved.nuevo, true);
  assert.deepEqual(saved.preferencias.regiones, ["metropolitana"]);
  // Solo el contador de la RM: el de Biobío cae por región y la enfermera por el modelo.
  assert.deepEqual(saved.avisos.map((a) => a.id), ["a"]);

  const perfil = await tools.ver_perfil({ phone });
  assert.equal(perfil.preferencias.resumen, "busco de contador");
  assert.deepEqual(perfil.preferencias.regiones, ["metropolitana"]);
  assert.equal(perfil.avisos_automaticos, "activos");
  assert.equal(perfil.avisos_enviados, 1);
  await assert.rejects(tools.ver_perfil({ phone: "+56900000077" }), /todavía no ha dicho/);

  // Actualizar un campo conserva los demás.
  const updated = await tools.guardar_preferencias({ phone, sueldo_minimo: 800000 });
  assert.equal(updated.nuevo, false);
  assert.equal(updated.preferencias.resumen, "busco de contador");
  assert.deepEqual(updated.avisos, []);

  // Llegan avisos nuevos: uno calza, otro paga menos del mínimo, otro es de otra profesión.
  await new Promise((r) => setTimeout(r, 5));
  await addJob(db, { id: "d", title: "Contador tributario" });
  await addJob(db, { id: "e", title: "Contador junior", salary: 500000 });
  await addJob(db, { id: "f", title: "Vendedor de tienda" });
  const judged: string[] = [];
  const judge: Judge = async (_u, _p, jobs) =>
    jobs.map((j) => {
      judged.push(j.id);
      return { ok: j.title.includes("Contador"), reason: "calza" };
    });
  const matched = await matchAll(db, judge);
  assert.equal(matched.pending, 1);
  assert.deepEqual(judged.sort(), ["d", "f"]);
  // Una segunda corrida sin avisos nuevos no vuelve a evaluar nada.
  judged.length = 0;
  assert.equal((await matchAll(db, judge)).pending, 0);
  assert.deepEqual(judged, []);

  // Ventana abierta: va como texto y queda enviado.
  const sentTexts: string[] = [];
  const open: Sender = async (m) => {
    sentTexts.push(m.text);
    return { status: 202, mode: "text" };
  };
  const n1 = await notifyAll(db, open, { ignoreSchedule: true });
  assert.equal(n1.sent, 1);
  assert.match(sentTexts[0]!, /Contador tributario/);
  assert.equal((await notifyAll(db, open, { ignoreSchedule: true })).sent, 0);

  await tools.registrar_opinion({ phone, aviso_id: "d", util: false, motivo: "piden inglés" });
  await assert.rejects(tools.registrar_opinion({ phone, aviso_id: "zzz", util: true }), /No le hemos mandado/);

  // Ventana cerrada: va la plantilla y el aviso sigue pendiente hasta que la persona responde.
  await new Promise((r) => setTimeout(r, 5));
  await addJob(db, { id: "g", title: "Contador de costos" });
  await matchAll(db, approveAll);
  const calls: Array<{ template: boolean }> = [];
  const closed: Sender = async (m) => {
    calls.push({ template: Boolean(m.template) });
    return m.template ? { status: 202, mode: "template" } : { status: 422, code: "outside_window" };
  };
  assert.equal((await notifyAll(db, closed, { ignoreSchedule: true })).template, 1);
  assert.deepEqual(calls, [{ template: false }, { template: true }]);
  const pending = await tools.avisos_pendientes({ phone });
  assert.deepEqual(pending.avisos.map((a) => a.id), ["g"]);
  assert.deepEqual((await tools.avisos_pendientes({ phone })).avisos, []);

  // En pausa no se evalúa ni se manda nada.
  await tools.pausar_avisos({ phone, pausar: true });
  await new Promise((r) => setTimeout(r, 5));
  await addJob(db, { id: "h", title: "Contador auditor" });
  assert.equal((await matchAll(db, approveAll)).users, 0);

  assert.deepEqual(await tools.borrar_mis_datos({ phone }), { borrado: true });
  const left = db.prepare("SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM deliveries) AS n").get() as { n: number };
  assert.equal(left.n, 0);
});

test("con las invitaciones a la app, por WhatsApp los avisos no se muestran: quedan pendientes y la herramienta da el link", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "w1", title: "Vendedor", company: "Acme" });
  await addJob(db, { id: "w2", title: "Vendedor", company: "Otra" });
  const tools = createTools(db, fakeEmbed, null, {}, { appInvites: true });
  const phone = "+56900000031";
  const pending = () => (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(phone) as { n: number }).n;

  // Guarda el perfil igual, y lo que encuentra queda esperando en la app.
  const saved = await tools.guardar_preferencias({ phone, resumen: "vendedor", canal: "whatsapp" });
  assert.equal(saved.guardado, true);
  assert.deepEqual(saved.avisos, []);
  assert.equal(saved.en_la_app, true);
  assert.equal(saved.avisos_en_la_app, 2);
  assert.equal(redeemAppLink(db, saved.link.split("/a/")[1]!), phone);
  assert.equal(pending(), 2);
  // Pedirlos por WhatsApp tampoco los muestra ni los da por vistos.
  const asked = await tools.avisos_pendientes({ phone, canal: "whatsapp" });
  assert.deepEqual([asked.avisos, asked.en_la_app, asked.avisos_en_la_app], [[], true, 2]);
  const searched = await tools.buscar_avisos({ phone, canal: "whatsapp" });
  assert.deepEqual([searched.avisos, searched.en_la_app, searched.avisos_en_la_app, searched.sin_novedades], [[], true, 2, false]);
  assert.equal(pending(), 2);
  // En la app, sí.
  assert.equal((await tools.avisos_pendientes({ phone, canal: "android" })).avisos.length, 2);
  assert.equal(pending(), 0);
  // Sin las invitaciones, por WhatsApp se muestran como siempre.
  await addJob(db, { id: "w3", title: "Vendedor", company: "Tercera" }, new Date(Date.now() + 1000).toISOString());
  const plain = createTools(db, fakeEmbed, null);
  assert.equal((await plain.buscar_avisos({ phone, canal: "whatsapp" })).avisos.length, 1);
});

test("un aviso republicado con otro id se muestra una sola vez", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "r1", title: "Vendedor - Osorno", company: "Acme", location: "Osorno" });
  await addJob(db, { id: "r2", title: "Vendedor - Osorno", company: "Acme", location: "Osorno" });
  await addJob(db, { id: "r3", title: "Vendedor - Osorno", company: "Otra", location: "Osorno" });
  const tools = createTools(db, fakeEmbed, null);
  const saved = await tools.guardar_preferencias({ phone: "+56900000009", resumen: "vendedor" });
  assert.equal(saved.avisos.length, 2);
});

test("la misma empresa escrita de otra forma es el mismo aviso, también si ya le llegó; los más nuevos van primero", async () => {
  const db = openDb(":memory:");
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  await addJob(db, { id: "t1", title: "Analista de Ciberseguridad", company: "Teleductos", location: "Santiago, Metropolitana de Santiago" });
  await addJob(db, { id: "t2", title: "Analista de Ciberseguridad", company: "Gtd Teleductos S.A", location: "Santiago, Metropolitana de Santiago" });
  await addJob(db, { id: "otra", title: "Analista de Ciberseguridad", company: "Compunet", location: "Providencia" });
  db.prepare("UPDATE jobs SET published_at = ? WHERE id IN ('t1', 't2')").run(day(20));
  db.prepare("UPDATE jobs SET published_at = ? WHERE id = 'otra'").run(day(1));
  assert.ok(sameAd({ title: "Vendedor", company: "Acme", location: "Maipú", region: "metropolitana", salary: null },
    { title: "vendedor", company: "ACME SpA", location: null, region: "metropolitana", salary: 500000 }));
  assert.ok(!sameAd({ title: "Vendedor", company: "Acme", location: "Maipú", region: "metropolitana", salary: null },
    { title: "Vendedor", company: "Acme", location: "Puente Alto", region: "metropolitana", salary: null }));
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56900000010";
  const saved = await tools.guardar_preferencias({ phone, resumen: "analista", cargos: ["analista de ciberseguridad"] });
  // Uno de Teleductos, no los dos, y el de ayer antes que el de hace 20 días aunque se parezcan igual.
  assert.equal(saved.avisos.length, 2);
  assert.equal(saved.avisos[0]!.id, "otra");
  assert.ok(["t1", "t2"].includes(saved.avisos[1]!.id));
  // El otro de Teleductos no vuelve en la próxima búsqueda: ya le llegó ese aviso desde el mismo portal.
  db.prepare("UPDATE users SET searched_at = NULL WHERE phone = ?").run(phone);
  const user = getUser(db, phone)!;
  const queries = queriesOf(db.prepare("SELECT embedding, role_embeddings FROM users WHERE phone = ?").get(phone) as any);
  assert.deepEqual(rank(db, user, queries, { limit: 10, skipStatuses: ["sent"] }).map((s) => s.job.id), []);
});

test("un aviso remoto publicado en varias ciudades llega una sola vez; entre confidenciales sigue contando el lugar", async () => {
  const remoto = (region: string, company: string | null = "Ventas Online SpA") =>
    ({ title: "Vendedor, ventas por internet", company, location: null, region, salary: 700000, modality: "remoto" });
  assert.ok(sameAd(remoto("atacama"), remoto("arica")));
  // Por la extracción, cuando el portal no dice la modalidad.
  assert.ok(sameAd({ ...remoto("atacama"), modality: null, facts: JSON.stringify({ modality: "remoto" }) }, remoto("metropolitana")));
  assert.ok(!sameAd(remoto("atacama", "Confidencial"), remoto("arica", "Confidencial")));
  assert.ok(!sameAd(remoto("atacama"), { ...remoto("arica"), modality: "presencial" }));
  assert.ok(!sameAd(remoto("atacama"), remoto("arica", "Otra Empresa")));

  const db = openDb(":memory:");
  for (const [id, region] of [["v1", "atacama"], ["v2", "metropolitana"], ["v3", "arica y parinacota"]]) {
    await addJob(db, { id: id!, title: "Vendedor, ventas por internet", company: "Ventas Online SpA", region: region!, modality: "remoto" });
  }
  const tools = createTools(db, fakeEmbed, null);
  const saved = await tools.guardar_preferencias({ phone: "+56900000011", resumen: "vendedor", cargos: ["vendedor"], regiones: ["Antofagasta"] });
  assert.equal(saved.avisos.length, 1);
});

test("cada persona solo recibe avisos de su país; en uno cerrado queda en la lista de espera", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "cl", title: "Vendedor Santiago" });
  await addJob(db, { id: "pe1", title: "Vendedor Miraflores", country: "PE", region: "lima" });
  await addJob(db, { id: "pe2", title: "Vendedor Trujillo", country: "PE", region: "la libertad" });
  await addJob(db, { id: "ar", title: "Vendedor Palermo", country: "AR", region: null });
  const tools = createTools(db, fakeEmbed, null);
  const pe = await tools.guardar_preferencias({ phone: "+51987654321", resumen: "vendedor", regiones: ["Lima"] });
  assert.equal(pe.preferencias.pais, "Perú");
  assert.deepEqual(pe.avisos.map((a) => a.id), ["pe1"]);
  // Un país de Latinoamérica sin abrir, por el número o pidiéndolo: el perfil se guarda en la lista de espera, sin buscar.
  const arPhone = "+5491122223333";
  const ar = await tools.guardar_preferencias({ phone: arPhone, resumen: "vendedor" });
  assert.deepEqual([ar.avisos, ar.lista_de_espera, ar.pais, ar.paises_abiertos], [[], true, "Argentina", "Chile, México, Perú y Colombia"]);
  assert.deepEqual([getUser(db, arPhone)!.active, getUser(db, arPhone)!.paused_reason], [false, "pais"]);
  const moved = await tools.guardar_preferencias({ phone: "+56911110000", resumen: "vendedor", pais: "Argentina" });
  assert.deepEqual([moved.lista_de_espera, moved.preferencias.pais], [true, "Argentina"]);
  // Fuera de Latinoamérica, o un país que no es: tiene que decir dónde busca.
  await assert.rejects(tools.guardar_preferencias({ phone: "+5511912345678", resumen: "vendedor" }), /no es de Latinoamérica/);
  await assert.rejects(tools.guardar_preferencias({ phone: "+56911110001", resumen: "vendedor", pais: "Narnia" }), /no es un país de Latinoamérica/);
  const co = await tools.guardar_preferencias({ phone: "+5511912345678", resumen: "vendedor", pais: "Chile" });
  assert.deepEqual(co.avisos.map((a) => a.id), ["cl"]);
  // Cambiar el perfil en espera lo deja en espera (y anotado una vez); cambiarse a un país abierto lo reanuda.
  assert.equal((await tools.guardar_preferencias({ phone: arPhone, resumen: "vendedor de tienda" })).lista_de_espera, true);
  const back = await tools.guardar_preferencias({ phone: arPhone, pais: "Chile" });
  assert.deepEqual([back.lista_de_espera, back.avisos.map((a) => a.id)], [undefined, ["cl"]]);
  const events = db.prepare("SELECT kind, reason FROM user_events WHERE phone = ? ORDER BY id").all(arPhone).map((e: any) => `${e.kind} ${e.reason}`);
  assert.deepEqual(events, ["pausa pais", "reanuda pais"]);
});

test("en la lista de espera las herramientas no buscan y le dicen al agente por qué", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+5491133334444";
  await tools.guardar_preferencias({ phone, resumen: "vendedor" });
  const perfil = await tools.ver_perfil({ phone });
  assert.deepEqual([perfil.avisos_automaticos, perfil.lista_de_espera, perfil.pais], ["lista de espera", true, "Argentina"]);
  const waiting = { lista_de_espera: true, pais: "Argentina", paises_abiertos: "Chile, México, Perú y Colombia" };
  assert.deepEqual(await tools.buscar_avisos({ phone }), { avisos: [], sin_novedades: false, ...waiting });
  assert.deepEqual(await tools.avisos_pendientes({ phone }), { avisos: [], ...waiting });
  // Pedir que siga buscando la deja en espera. Una pausa pedida se queda así: cuando el país abra, no se levanta sola.
  assert.deepEqual(await tools.pausar_avisos({ phone }), { activo: false, ...waiting });
  await tools.pausar_avisos({ phone, pausar: true });
  assert.equal(getUser(db, phone)!.paused_reason, "pedido");
  await tools.pausar_avisos({ phone });
  assert.equal(getUser(db, phone)!.paused_reason, "pais");
  // Quien seguía activo en un país que se cerró y escribe antes del aviso pasa a la lista de espera, y el agente lo sabe.
  const pe = "+51911112222";
  await tools.guardar_preferencias({ phone: pe, resumen: "vendedor" });
  db.prepare("UPDATE users SET country = 'AR' WHERE phone = ?").run(pe);
  assert.equal((await tools.ver_perfil({ phone: pe })).lista_de_espera, true);
  assert.deepEqual([getUser(db, pe)!.active, getUser(db, pe)!.paused_reason], [false, "pais"]);
});

test("al cerrar un país, quien estaba activo ahí queda en la lista de espera con un aviso, y vuelve cuando abre", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const [wa, app, late, optout] = ["+51911110001", "+51911110002", "+51911110003", "+51911110004"];
  await addJob(db, { id: "pe", title: "Vendedor Lima", country: "PE", region: "lima" });
  for (const phone of [wa, app, late, optout]) {
    await tools.guardar_preferencias({ phone, resumen: "vendedor" });
    db.prepare("INSERT OR REPLACE INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'pe', 1, 'pending', ?)").run(phone, now());
  }
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at) VALUES ('h', ?, ?, ?)").run(app, now(), now());
  // Las pruebas tienen abiertos Chile, México, Perú y Colombia: el país que se cierra es Argentina.
  db.prepare("UPDATE users SET country = 'AR'").run();
  const sent: Array<Parameters<Sender>[0]> = [];
  const send: Sender = async (m) => {
    sent.push(m);
    if (m.to === optout) return { status: 403, code: "opted_out" };
    if (m.channel === "app") return { status: 202, id: 1 };
    if (!m.template) return { status: 409, code: "outside_window" };
    // La plantilla de quien no alcanzó a recibirlo todavía no está aprobada.
    return m.to === late ? { status: 400, code: "template_rejected", message: "pendiente" } : { status: 202, id: 300 };
  };
  // A las 3 de la mañana en Buenos Aires no se le escribe a nadie.
  const night = await syncCountries(db, send, { at: new Date(Date.UTC(2026, 11, 3, 6)) });
  assert.deepEqual([night.waiting, sent.length], [4, 0]);
  // A las 10, sí: en la app por el chat, y por WhatsApp con la plantilla y el país.
  const at = new Date(Date.UTC(2026, 11, 3, 13));
  const run = await syncCountries(db, send, { at });
  assert.deepEqual([run.paused, run.failed], [3, 1]);
  assert.match(run.errors[0]!, /pais_en_pausa/);
  const text = countryPauseText("Argentina");
  assert.deepEqual(sent.filter((m) => m.to === app).map((m) => [m.channel, m.text]), [["app", text]]);
  assert.deepEqual(sent.filter((m) => m.to === wa).at(-1)!.template, { name: "pais_en_pausa", language: "es", params: ["Argentina"] });
  assert.equal(sent.filter((m) => m.to === wa).at(-1)!.text, text);
  const state = (phone: string) => [getUser(db, phone)!.active, getUser(db, phone)!.paused_reason];
  assert.deepEqual([wa, app, late, optout].map(state), [[false, "pais"], [false, "pais"], [true, null], [false, "baja"]]);
  assert.equal(getUser(db, wa)!.last_message_id, 300);
  const pending = (phone: string) => (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(phone) as { n: number }).n;
  assert.deepEqual([wa, late].map(pending), [0, 1]);
  // Mientras el aviso no sale sigue activa, pero en un país cerrado no se cruza ni se le manda nada.
  assert.equal((await matchAll(db, approveAll)).users, 0);
  const before = sent.length;
  await notifyAll(db, send, { at, replied: async () => false, push: null });
  assert.equal(sent.length, before);
  // Quien estaba en pausa por no responder y responde en un país cerrado pasa a la lista de espera, no vuelve.
  const quiet = "+51911110005";
  await tools.guardar_preferencias({ phone: quiet, resumen: "vendedor" });
  db.prepare("UPDATE users SET country = 'AR', last_message_id = 77 WHERE phone = ?").run(quiet);
  pauseUser(db, quiet, "sin_respuesta");
  assert.equal((await notifyAll(db, send, { at, replied: async (id) => id === 77, push: null })).resumed, 0);
  assert.deepEqual(state(quiet), [false, "pais"]);
  // El país abre: vuelve quien esperaba, con los avisos de los últimos días; quien se dio de baja, no.
  db.prepare("UPDATE users SET country = 'PE'").run();
  const reopen = await syncCountries(db, send, { at });
  assert.deepEqual([reopen.reopened, reopen.paused], [3, 0]);
  assert.deepEqual([wa, app, quiet, optout].map(state), [[true, null], [true, null], [true, null], [false, "baja"]]);
  assert.equal(getUser(db, wa)!.matched_until, new Date(at.getTime() - 3 * 86_400_000).toISOString());
});

test("con historia, al juez solo llegan los candidatos más parecidos de cada persona; los demás quedan sin revisar", async () => {
  const db = openDb(":memory:");
  const phone = "+56911110077";
  await createTools(db, fakeEmbed, null).guardar_preferencias({ phone, resumen: "contador", cargos: ["contador"] });
  assert.equal(judgeCutoff(db, phone), null);
  // 100 candidatos anteriores con parecido 0,00 a 0,99: el 30% de arriba parte en 0,70.
  const old = new Date(Date.now() - 86_400_000).toISOString();
  const past = db.prepare("INSERT INTO deliveries (phone, job_id, score, reason, status, created_at) VALUES (?, ?, ?, '', 'rejected', ?)");
  for (let i = 0; i < JUDGE_MIN_HISTORY; i++) past.run(phone, `antes:${i}`, i / 100, old);
  assert.ok(Math.abs(judgeCutoff(db, phone)! - 0.7) < 1e-9);

  await new Promise((r) => setTimeout(r, 5));
  await addJob(db, { id: "cerca", title: "Contador tributario" });
  await addJob(db, { id: "lejos", title: "Vendedor de tienda" });
  const judged: string[] = [];
  const judge: Judge = async (_u, _p, jobs) => jobs.map((j) => (judged.push(j.id), { ok: true, reason: "calza" }));
  const run = await matchAll(db, judge);
  assert.deepEqual(judged, ["cerca"]);
  assert.equal(run.skipped, 1);
  const status = (id: string) => (db.prepare("SELECT status FROM deliveries WHERE phone = ? AND job_id = ?").get(phone, id) as any).status;
  assert.equal(status("lejos"), "skipped");
  // No se vuelve a considerar en la corrida siguiente, y el embudo no lo cuenta como evaluado.
  judged.length = 0;
  await matchAll(db, judge);
  assert.deepEqual(judged, []);
  const funnel = stats(db).funnel as Record<string, number>;
  assert.equal(funnel.skipped, 1);
  assert.equal(funnel.evaluated, JUDGE_MIN_HISTORY + 1);
  // Cambiar el perfil borra los candidatos sin revisar, como los rechazados: se vuelven a mirar con el perfil nuevo.
  await createTools(db, fakeEmbed, null).guardar_preferencias({ phone, cargos: ["contador", "vendedor"] });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM deliveries WHERE phone = ? AND status = 'skipped'").get(phone)!.n, 0);
  assert.equal(judgeCutoff(db, phone), null);
});

test("datos del aviso: se leen con valores válidos o null, y lo que no quiere se traduce a etiquetas", () => {
  const [a, b, c] = parseFacts(
    'Listo: {"avisos":[{"n":1,"experiencia":2,"nivel":"junior","modalidad":"presencial","comuna":" Maipú ","sueldo":650000.4,"funciones":["atencion_publico","x"]},' +
      '{"n":2,"experiencia":"dos","nivel":"gerente","modalidad":"oficina","comuna":"","sueldo":-1,"funciones":"ventas"},{"n":9}]}',
    3,
  );
  assert.deepEqual(a, { experience: 2, level: "junior", modality: "presencial", locality: "Maipú", salary: 650000, tags: ["atencion_publico"] });
  assert.deepEqual(b, { experience: null, level: null, modality: null, locality: null, salary: null, tags: [] });
  assert.equal(c, null);
  assert.throws(() => parseFacts("no sé", 1), /no devolvió JSON/);
  assert.deepEqual([...excludedTags(["atención al público", "nada de call center", "turnos de noche", "San Felipe"])].sort(), [
    "atencion_publico", "call_center", "turnos_noche",
  ]);
});

test("filtros con los datos del aviso: experiencia, práctica, modalidad, sueldo, funciones y comuna", () => {
  const user = {
    regions: [], modalities: [], modality_regions: {}, min_salary: null, exclude: [] as string[], job_kinds: [] as JobKind[],
    first_job: null as boolean | null, localities: [] as string[],
  };
  const job = { title: "Asistente contable", region: "metropolitana", modality: null, salary: null, job_type: null, locality: "", facts: null as string | null };
  const withFacts = (f: Partial<JobFacts>) => ({
    ...job, facts: JSON.stringify({ experience: null, level: null, modality: null, locality: null, salary: null, tags: [], ...f }),
  });
  // Sin datos, nada cambia.
  assert.ok(passesFilters({ ...user, first_job: true, exclude: ["atención al público"], localities: ["Maipú"] }, job));
  // Primer trabajo: más de un año de experiencia, o un nivel semi senior o más arriba, no.
  assert.ok(!passesFilters({ ...user, first_job: true }, withFacts({ experience: 3 })));
  assert.ok(passesFilters({ ...user, first_job: true }, withFacts({ experience: 1, level: "junior" })));
  assert.ok(!passesFilters({ ...user, first_job: true }, withFacts({ level: "senior" })));
  assert.ok(passesFilters({ ...user, first_job: false }, withFacts({ experience: 3 })));
  // Práctica o empleo.
  assert.ok(!passesFilters({ ...user, job_kinds: ["full_time"] }, withFacts({ level: "practica" })));
  assert.ok(!passesFilters({ ...user, job_kinds: ["practica"] }, withFacts({ level: "junior" })));
  assert.ok(passesFilters({ ...user, job_kinds: ["practica"] }, withFacts({ level: "trainee" })));
  assert.ok(passesFilters({ ...user, job_kinds: ["practica", "full_time"] }, withFacts({ level: "junior" })));
  // Modalidad y sueldo que el portal no trae en sus campos.
  assert.ok(!passesFilters({ ...user, modalities: ["remoto"] as Modality[] }, withFacts({ modality: "presencial" })));
  assert.ok(!passesFilters({ ...user, min_salary: 700000 }, withFacts({ salary: 500000 })));
  // Lo que no quiere, en las funciones aunque no esté en el título.
  assert.ok(!passesFilters({ ...user, exclude: ["atención al público"] }, withFacts({ tags: ["atencion_publico"] })));
  assert.ok(passesFilters({ ...user, exclude: ["call center"] }, withFacts({ tags: ["atencion_publico"] })));
  // Comuna: la del portal o la que se leyó en el aviso; remoto, en cualquier parte.
  const maipu = { ...user, localities: ["Maipú", "Cerrillos", "Viña del Mar"] };
  assert.ok(!passesFilters(maipu, { ...job, locality: "quilicura" }));
  assert.ok(passesFilters(maipu, { ...job, locality: "maipu" }));
  assert.ok(passesFilters(maipu, { ...job, locality: "mar vina" }));
  // "Santiago" a secas cuenta como Santiago Centro: a quien nombró comunas lejos del centro no le llega.
  assert.ok(!passesFilters(maipu, { ...job, locality: "santiago" }));
  assert.ok(!passesFilters(maipu, withFacts({ locality: "Gran Santiago" })));
  assert.ok(passesFilters({ ...user, localities: ["Quinta Normal", "Santiago Centro"] }, { ...job, locality: "santiago" }));
  assert.ok(passesFilters({ ...user, localities: ["Ñuñoa", "Santiago"] }, { ...job, locality: "santiago" }));
  assert.ok(passesFilters(maipu, { ...job, locality: "santiago", modality: "remoto" }));
  // Otra ciudad grande a secas no dice el distrito: no descarta.
  assert.ok(passesFilters({ ...user, localities: ["Miraflores"] }, { ...job, locality: "lima" }));
  assert.ok(!passesFilters(maipu, withFacts({ locality: "Quilicura" })));
  assert.ok(passesFilters(maipu, { ...withFacts({ locality: "Quilicura", modality: "remoto" }) }));
  assert.ok(!elsewhere([], { locality: "quilicura", facts: null }));
});

test("la extracción lee los avisos abiertos sin datos, los nuevos primero, no repetidos, de países con alguien activo", async () => {
  const db = openDb(":memory:");
  await createTools(db, fakeEmbed, null).guardar_preferencias({ phone: "+56911110088", resumen: "contador", cargos: ["contador"] });
  // Los avisos llegan después de guardar el perfil, para que el cruce del final los vea.
  await new Promise((r) => setTimeout(r, 5));
  // Los que llegaron antes de que existiera la lectura también se leen, después de los nuevos; los cerrados (sin
  // embedding) y los publicados hace más de un mes, no.
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
  await addJob(db, { id: "nuevo", title: "Contador junior" });
  await addJob(db, { id: "viejo", title: "Contador senior" }, old);
  await addJob(db, { id: "cerrado", title: "Contador auditor" }, old);
  db.prepare("UPDATE jobs SET embedding = NULL WHERE id = 'cerrado'").run();
  await addJob(db, { id: "antiguo", title: "Contador de costos" }, old);
  db.prepare("UPDATE jobs SET published_at = ? WHERE id = 'antiguo'").run(new Date(Date.now() - 40 * 86_400_000).toISOString());
  await addJob(db, { id: "repetido", title: "Contador junior" });
  db.prepare("UPDATE jobs SET duplicate_of = 'nuevo' WHERE id = 'repetido'").run();
  await addJob(db, { id: "otherCountry", title: "Contador", country: "PE", region: "lima" });
  const prompts: string[] = [];
  const reply = (prompt: string) => {
    prompts.push(prompt);
    const n = prompt.match(/### Aviso/g)!.length;
    return JSON.stringify({ avisos: Array.from({ length: n }, (_, i) => ({ n: i + 1, experiencia: 0, nivel: "junior", funciones: [] })) });
  };
  const report = await extractFacts(db, async (p) => reply(p), { model: "x/modelo" });
  assert.deepEqual(report, { jobs: 2, extracted: 2, errors: 0 });
  assert.ok(prompts[0]!.indexOf("Contador junior") < prompts[0]!.indexOf("Contador senior"));
  const facts = (id: string) => (db.prepare("SELECT facts FROM jobs WHERE id = ?").get(id) as { facts: string | null }).facts;
  assert.equal(JSON.parse(facts("nuevo")!).level, "junior");
  assert.equal(JSON.parse(facts("viejo")!).level, "junior");
  assert.equal(facts("cerrado"), null);
  assert.equal(facts("antiguo"), null);
  assert.equal(facts("repetido"), null);
  assert.equal(facts("otherCountry"), null);
  // Lo ya leído no se vuelve a leer; un lote que falla dos veces queda para la próxima corrida.
  assert.deepEqual(await extractFacts(db, async (p) => reply(p)), { jobs: 0, extracted: 0, errors: 0 });
  await addJob(db, { id: "otro", title: "Contador de costos" });
  assert.deepEqual(await extractFacts(db, async () => "sin json"), { jobs: 1, extracted: 0, errors: 1 });
  assert.equal(facts("otro"), null);

  // El modelo del juez queda anotado en cada aviso que revisó.
  const judge = Object.assign(async (_u: any, _p: any, jobs: any[]) => jobs.map(() => ({ ok: true, reason: "calza" })), { model: "x/juez" });
  await matchAll(db, judge);
  const models = db.prepare("SELECT DISTINCT model FROM deliveries WHERE phone = '+56911110088'").all() as Array<{ model: string }>;
  assert.deepEqual(models.map((m) => m.model), ["x/juez"]);
});

test("perfil: primer trabajo, estudios y tipo de trabajo se guardan y filtran", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "p1", title: "Práctica vendedor tienda" });
  await addJob(db, { id: "f1", title: "Vendedor senior", job_type: "Full-time" });
  let seen: any = null;
  const tools = createTools(db, fakeEmbed, async (u, _p, jobs) => {
    seen = u;
    return jobs.map(() => ({ ok: true, reason: "" }));
  });
  const phone = "+56922223333";
  const saved = await tools.guardar_preferencias({
    phone, resumen: "quiero trabajar de vendedor", estudios: "Técnico en administración, último año",
    primer_trabajo: true, tipos: ["practica"],
  });
  assert.deepEqual(saved.avisos.map((a) => a.id), ["p1"]);
  assert.equal(saved.preferencias.primer_trabajo, true);
  assert.deepEqual(saved.preferencias.tipos, ["practica"]);
  assert.equal(seen.first_job, true);
  assert.equal(seen.studies, "Técnico en administración, último año");
  // Cambiar solo el tipo conserva lo demás y abre los avisos de jornada completa.
  const wider = await tools.guardar_preferencias({ phone, tipos: ["practica", "full_time"] });
  assert.equal(wider.preferencias.estudios, "Técnico en administración, último año");
  assert.deepEqual(wider.avisos.map((a) => a.id), ["f1"]);
  await assert.rejects(tools.guardar_preferencias({ phone, tipos: ["freelance"] }));
});

test("buscar avisos es la búsqueda del perfil, y sin avisos nuevos desde la última no se repite", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "a", title: "Contador general" });
  await addJob(db, { id: "b", title: "Técnicos en Enfermería UPC" });
  let judged: string[] = [];
  const tools = createTools(db, fakeEmbed, async (u, _p, jobs) => {
    judged.push(...jobs.map((j) => j.id));
    return jobs.map((j) => ({ ok: j.title.includes("Contador"), reason: "" }));
  });
  const phone = "+56933334444";
  const saved = await tools.guardar_preferencias({ phone, resumen: "busco de contador" });
  assert.deepEqual(saved.avisos.map((a) => a.id), ["a"]);

  // Guardar el perfil ya buscó y no llegó nada desde entonces: se dice así, sin buscar ni evaluar de nuevo.
  judged = [];
  assert.deepEqual(await tools.buscar_avisos({ phone }), { avisos: [], sin_novedades: true });
  assert.deepEqual(judged, []);

  // Llegan avisos nuevos: se busca con el perfil y el modelo deja solo lo que le sirve. Una consulta propia ya no
  // existe y se ignora: con ella, a una psicóloga que buscó "psicóloga clínica" le llegó un técnico en enfermería.
  await new Promise((r) => setTimeout(r, 5));
  await addJob(db, { id: "c", title: "Contador tributario" });
  await addJob(db, { id: "d", title: "Enfermera clínica" });
  const found = await tools.buscar_avisos({ phone, consulta: "enfermera", region: "Biobío" });
  assert.deepEqual(found.avisos.map((a) => a.id), ["c"]);
  assert.equal(found.sin_novedades, false);
  assert.deepEqual(judged.sort(), ["c", "d"]);
  assert.equal((await tools.buscar_avisos({ phone })).sin_novedades, true);

  // Lo que el match dejó listo y todavía no se mandó también cuenta como novedad.
  db.prepare("UPDATE deliveries SET status = 'pending' WHERE phone = ? AND job_id = 'c'").run(phone);
  const pending = await tools.buscar_avisos({ phone });
  assert.deepEqual(pending.avisos.map((a) => a.id), ["c"]);
});

test("duplicados: el mismo aviso en dos portales o republicado se guarda una vez como original", async () => {
  const base = {
    source: "bumeran", country: "PE" as const, url: "https://x", location: "Miraflores, Lima", region: "lima",
    modality: null, job_type: "Full-time", salary: null, published_at: null,
  };
  const a = { ...base, id: "bumeran-pe:1", source_id: "1", title: "Analista Contable", company: "Activos S.A.C.", description: "Texto A" };
  // Otro portal: otro id, la empresa escrita distinto, el lugar en otro orden.
  const b = { ...base, id: "computrabajo-pe:9", source_id: "9", source: "computrabajo", title: "ANALISTA CONTABLE", company: "ACTIVOS S A C", location: "Lima, Miraflores", description: "Texto B" };
  const other = { ...base, id: "bumeran-pe:2", source_id: "2", title: "Analista Contable", company: "Otra Empresa", description: "Texto C" };
  const arequipa = { ...base, id: "bumeran-pe:3", source_id: "3", title: "Analista Contable", company: "Activos S.A.C.", region: "arequipa", description: "Texto D" };
  // Confidenciales: mismo título, pero solo son el mismo aviso si el texto coincide.
  const conf1 = { ...base, id: "bumeran-pe:4", source_id: "4", title: "Vendedor", company: null, description: "Buscamos vendedor para tienda de ropa" };
  const conf2 = { ...base, id: "computrabajo-pe:5", source_id: "5", title: "Vendedor", company: null, description: "Buscamos vendedor para tienda de ropa" };
  const conf3 = { ...base, id: "bumeran-pe:6", source_id: "6", title: "Vendedor", company: null, description: "Ferretería requiere vendedor de mostrador" };
  assert.equal(dedupeKey(a), dedupeKey(b));
  assert.notEqual(dedupeKey(a), dedupeKey(other));
  assert.notEqual(dedupeKey(a), dedupeKey(arequipa));
  assert.equal(dedupeKey(conf1), dedupeKey(conf2));
  assert.notEqual(dedupeKey(conf1), dedupeKey(conf3));

  // La misma vacante en otra tienda de la misma región no es un duplicado.
  const surco = { ...a, id: "bumeran-pe:10", source_id: "10", location: "Santiago de Surco, Lima" };
  assert.equal(dedupeKey(a), dedupeKey(surco));
  assert.deepEqual(localityOf(a), ["miraflores"]);
  assert.deepEqual(localityOf(b), ["miraflores"]);
  assert.equal(sameLocality(localityOf(a), localityOf(surco)), false);
  assert.deepEqual(localityOf({ location: "R.Metropolitana, Santiago - Maipú", region: "metropolitana" }), ["maipu", "santiago"]);
  assert.equal(sameLocality(["maipu"], ["maipu", "santiago"]), true);
  assert.equal(sameLocality(["maipu"], []), true);

  const db = openDb(":memory:");
  const source = (jobs: NewJob[]) => async () => ({ jobs, pages: 1, invalid: 0 });
  const first = await ingest(db, fakeEmbed, { "bumeran-pe": { source: source([a, other, arequipa, conf1, conf3, surco]), maxPages: 1 } });
  assert.deepEqual([first["bumeran-pe"]!.added, first["bumeran-pe"]!.duplicates], [6, 0]);
  // Una corrida posterior de otro portal trae dos repetidos y, además, el mismo aviso dos veces en su propio lote.
  const fresh = { ...base, id: "computrabajo-pe:7", source_id: "7", source: "computrabajo", title: "Diseñador", company: "Estudio", description: "x" };
  const freshAgain = { ...fresh, id: "computrabajo-pe:8", source_id: "8" };
  const second = await ingest(db, fakeEmbed, { "computrabajo-pe": { source: source([b, conf2, fresh, freshAgain]), maxPages: 1 } });
  assert.deepEqual([second["computrabajo-pe"]!.added, second["computrabajo-pe"]!.duplicates], [1, 3]);
  const dup = db.prepare("SELECT duplicate_of, embedding FROM jobs WHERE id = ?").get("computrabajo-pe:9") as any;
  assert.equal(dup.duplicate_of, "bumeran-pe:1");
  assert.equal(dup.embedding, null);

  // A la persona le llega una sola vez, aunque el duplicado haya llegado después de su registro.
  const tools = createTools(db, fakeEmbed, null);
  const saved = await tools.guardar_preferencias({ phone: "+51987000111", resumen: "contador analista" });
  const ids = saved.avisos.map((x) => x.id);
  assert.ok(ids.includes("bumeran-pe:1"));
  assert.ok(!ids.includes("computrabajo-pe:9"));
  assert.equal(new Set(ids).size, ids.length);

  // Un portal dice la empresa y otro no (o la deja confidencial), y cada uno da el lugar a su manera: es el mismo
  // aviso si la descripción es en buena parte la misma. Con otra descripción, son dos avisos.
  const text = "Buscamos asesor comercial para desarrollo de negocios en el sector salud, con cartera de clientes y metas mensuales.";
  const withCo = { ...base, id: "bumeran-pe:20", source_id: "20", title: "Asesor Comercial - Sector Salud", company: "PeopleGo", location: "San Isidro, Lima", description: text };
  const noCo = { ...withCo, id: "computrabajo-pe:21", source_id: "21", source: "computrabajo", company: null, location: "Lima", description: `${text} Postula aquí.` };
  const confCo = { ...noCo, id: "computrabajo-pe:22", source_id: "22", company: "Empresa Confidencial", location: "Miraflores, Lima" };
  const otherAd = { ...noCo, id: "computrabajo-pe:23", source_id: "23", description: "Clínica requiere asesor para venta de planes de salud en sucursal, turnos rotativos." };
  assert.equal(companyKey("Empresa Confidencial"), "");
  await ingest(db, fakeEmbed, { "bumeran-pe": { source: source([withCo]), maxPages: 1 } });
  const third = await ingest(db, fakeEmbed, { "computrabajo-pe": { source: source([noCo, confCo, otherAd]), maxPages: 1 } });
  assert.deepEqual([third["computrabajo-pe"]!.added, third["computrabajo-pe"]!.duplicates], [1, 2]);
  const dupOf = (id: string) => (db.prepare("SELECT duplicate_of FROM jobs WHERE id = ?").get(id) as any).duplicate_of;
  assert.equal(dupOf("computrabajo-pe:21"), "bumeran-pe:20");
  assert.equal(dupOf("computrabajo-pe:22"), "bumeran-pe:20");
  assert.equal(dupOf("computrabajo-pe:23"), null);
  assert.ok(sharedWords(text, otherAd.description) < SAME_AD_WORDS);

  // El mismo cargo de la misma empresa en el mismo lugar, con sueldos muy distintos, son dos vacantes (un analista
  // profesional y uno técnico). El bruto en un portal y el líquido en otro no llegan a esa diferencia.
  const analyst = { ...base, id: "bumeran-pe:30", source_id: "30", title: "Analista", company: "Concesiones", salary: 3_119_367, description: "Gestionar requerimientos" };
  const analystTech = { ...analyst, id: "bumeran-pe:31", source_id: "31", salary: 1_308_696, description: "Apoyar requerimientos" };
  const analystElsewhere = { ...analyst, id: "computrabajo-pe:32", source_id: "32", source: "computrabajo", salary: 2_600_000 };
  const fourth = await ingest(db, fakeEmbed, { "bumeran-pe": { source: source([analyst, analystTech]), maxPages: 1 } });
  assert.deepEqual([fourth["bumeran-pe"]!.added, fourth["bumeran-pe"]!.duplicates], [2, 0]);
  await ingest(db, fakeEmbed, { "computrabajo-pe": { source: source([analystElsewhere]), maxPages: 1 } });
  assert.equal(dupOf("computrabajo-pe:32"), "bumeran-pe:30");
  assert.deepEqual([differentSalary(3_119_367, 1_308_696), differentSalary(3_119_367, 2_600_000), differentSalary(900_000, null)], [true, false, false]);
});

test("feedback: links con token cuentan clics, y la opinión y la postulación llegan a las métricas", async () => {
  config.publicUrl = "https://chambeando.test";
  try {
    const db = openDb(":memory:");
    await addJob(db, { id: "a", title: "Contador general" });
    await addJob(db, { id: "b", title: "Contador junior" });
    const tools = createTools(db, fakeEmbed, null);
    const phone = "+56933334444";
    const saved = await tools.guardar_preferencias({ phone, resumen: "contador" });
    const link = saved.avisos[0]!.url;
    assert.match(link, /^https:\/\/chambeando\.test\/r\/[a-z2-9]{10}$/);
    assert.ok(!link.includes("56933334444"));
    const token = link.split("/r/")[1]!;
    assert.equal(token, linkToken(phone, saved.avisos[0]!.id));

    // El clic redirige al aviso original y queda contado.
    assert.equal(recordClick(db, token), `https://x/${saved.avisos[0]!.id}`);
    recordClick(db, token);
    assert.equal(recordClick(db, "noexiste1234"), null);
    // Mayúsculas o un link cortado (6+ caracteres) siguen llevando al aviso; un comienzo demasiado corto, no.
    assert.equal(recordClick(db, token.toUpperCase()), `https://x/${saved.avisos[0]!.id}`);
    assert.equal(recordClick(db, token.slice(0, 7)), `https://x/${saved.avisos[0]!.id}`);
    assert.equal(recordClick(db, token.slice(0, 4)), null);

    // El agente puede mandar el código del link o el link entero en vez del id interno, o el código con el portal
    // adelante ("chiletrabajos:b3bz8emirs"). Recibe el aviso con su link, para poder repetírselo a la persona.
    const opinion = { registrado: true, aviso: { cargo: saved.avisos[0]!.cargo, empresa: "Confidencial", url: link } };
    assert.deepEqual(await tools.registrar_opinion({ phone, aviso_id: token, util: true }), opinion);
    assert.deepEqual(await tools.registrar_opinion({ phone, aviso_id: link, util: true }), opinion);
    assert.deepEqual(await tools.registrar_opinion({ phone, aviso_id: `chiletrabajos:${token}`, util: true }), opinion);
    assert.deepEqual(await tools.registrar_opinion({ phone, aviso_id: `laborum:${token.toUpperCase()}`, util: true }), opinion);
    await assert.rejects(tools.registrar_opinion({ phone, aviso_id: "zzzzzzzz", util: true }), /No le hemos mandado/);
    await assert.rejects(tools.registrar_opinion({ phone, aviso_id: "laborum:zzzzzzzz", util: true }), /No le hemos mandado/);
    // Un pedazo del título vale si calza con uno solo de los que recibió ("ID 1420 SERPAJ…" llegó como "1420").
    await assert.rejects(tools.registrar_opinion({ phone, aviso_id: "Contador", util: false }), /No le hemos mandado/);
    assert.equal((await tools.registrar_opinion({ phone, aviso_id: "junior", util: false })).registrado, true);
    await tools.registrar_opinion({ phone, aviso_id: saved.avisos[0]!.id, util: true, postulo: true });
    // Vatio no manda `util: false` en el body: si no viene, no le sirvió.
    await tools.registrar_opinion({ phone, aviso_id: saved.avisos[1]!.id, motivo: "pedían inglés" });
    const s = stats(db, 7);
    assert.equal(s.funnel.sent, 2);
    assert.equal(s.funnel.clicked, 1); // un aviso abierto, aunque con varios clics
    assert.equal(s.funnel.click_pct, 50);
    assert.equal(s.funnel.useful_pct, 50);
    assert.equal(s.funnel.applied, 1);
    assert.deepEqual(s.complaints.map((c) => ({ ...c })), [{ title: saved.avisos[1]!.cargo, feedback: "pedían inglés" }]);
    // Sin `motivo`, una segunda opinión no borra el que ya estaba.
    await tools.registrar_opinion({ phone, aviso_id: saved.avisos[1]!.id, util: false });
    assert.equal(stats(db, 7).complaints.length, 1);
  } finally {
    config.publicUrl = "";
  }
});

test("una base de la versión anterior recibe las columnas nuevas al abrirse", () => {
  const path = join(mkdtempSync(join(tmpdir(), "chambeando-")), "old.db");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE deliveries (phone TEXT NOT NULL, job_id TEXT NOT NULL, score REAL, reason TEXT, status TEXT NOT NULL,
    useful INTEGER, feedback TEXT, created_at TEXT NOT NULL, sent_at TEXT, PRIMARY KEY (phone, job_id))`);
  old.close();
  const db = openDb(path);
  const cols = (db.prepare("PRAGMA table_info(deliveries)").all() as Array<{ name: string }>).map((c) => c.name);
  for (const c of ["applied", "token", "clicks", "first_click_at"]) assert.ok(cols.includes(c), c);
});

test("consola de admin: su propia clave, solo lee y edita preferencias, sin teléfonos, y cada llamada queda registrada", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "a", title: "Contador general" });
  const server = createApp(db, fakeEmbed, "clave-backend", null, "clave-admin").listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, key: string, init: RequestInit = {}) =>
    fetch(base + path, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(init.headers ?? {}) } });
  try {
    const phone = "+56948454110";
    assert.equal((await call("/tools/guardar_preferencias", "clave-backend", { method: "POST", body: JSON.stringify({ phone, resumen: "contador", modalidades: ["remoto"] }) })).status, 200);
    // La clave de Vatio no abre la consola, ni la de la consola las herramientas.
    assert.equal((await call("/admin/overview", "clave-backend")).status, 401);
    assert.equal((await call("/tools/ver_perfil", "clave-admin", { method: "POST", body: "{}" })).status, 401);
    assert.equal((await call("/admin/overview", "clave-admin", { method: "POST" })).status, 405);

    const overview = await (await call("/admin/overview?days=7", "clave-admin")).json();
    assert.equal(overview.funnel.sent, 1);
    assert.equal(overview.users_by_country[0].country, "CL");
    const users = await (await call("/admin/users", "clave-admin")).json();
    assert.equal(users[0].phone, "+56 9 •••• 4110");
    assert.equal(users[0].id, phoneId(phone));
    const detail = await (await call(`/admin/users/${users[0].id}`, "clave-admin")).json();
    assert.equal(detail.deliveries[0].job_id, "a");
    // Lo único que escribe: las preferencias, con los campos de guardar_preferencias. El teléfono del cuerpo no
    // cuenta, y no se le buscan ni se le marcan avisos: los evalúa la próxima corrida.
    await addJob(db, { id: "b", title: "Contador de costos" });
    const patch = (id: string, body: unknown) => call(`/admin/users/${id}`, "clave-admin", { method: "PATCH", body: JSON.stringify(body) });
    const patched = await patch(users[0].id, { modalidades: [], excluir: ["atención de público"], phone: "+56911112222" });
    assert.equal(patched.status, 200);
    const fixed = await patched.json();
    assert.deepEqual(fixed.preferencias.modalidades, []);
    assert.deepEqual(fixed.preferencias.excluir, ["atención de público"]);
    assert.equal(fixed.preferencias.resumen, "contador");
    const perfil = await (await call("/tools/ver_perfil", "clave-backend", { method: "POST", body: JSON.stringify({ phone }) })).json();
    assert.deepEqual(perfil.preferencias.excluir, ["atención de público"]);
    assert.equal((await (await call("/admin/users", "clave-admin")).json()).length, 1);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status = 'sent'").get() as { n: number }).n, 1);
    assert.equal((await patch(users[0].id, { cargos: Array.from({ length: 11 }, (_, i) => `cargo ${i}`) })).status, 422);
    assert.equal((await patch("0000000000000000", { excluir: [] })).status, 404);
    assert.equal((await call("/admin/overview", "clave-admin", { method: "PATCH", body: "{}" })).status, 405);
    assert.ok(!JSON.stringify([overview, users, detail, fixed]).includes("48454110"), "un teléfono completo salió de la consola");

    const log = await (await call("/admin/log?limit=50", "clave-admin")).json();
    const tool = log.find((l: any) => l.path === "/tools/guardar_preferencias");
    assert.equal(tool.caller, "backend");
    assert.equal(tool.status, 200);
    assert.equal(tool.phone_id, phoneId(phone));
    const edit = log.find((l: any) => l.method === "PATCH" && l.status === 200);
    assert.equal(edit.caller, "admin");
    assert.equal(edit.phone_id, phoneId(phone));
    assert.ok(log.some((l: any) => l.path === "/admin/overview" && l.status === 401 && l.caller === "anon"));
    assert.ok(!JSON.stringify(log).includes("48454110"));
    // El registro no se puede editar.
    assert.throws(() => db.prepare("UPDATE api_log SET status = 200").run(), /solo agregar/);
  } finally {
    server.close();
  }
  assert.equal(maskPhone("+5215512345678"), "+52 1 •••• 5678");
});

test("consola de admin: busca avisos por frase, región y fuente, con el mismo corte que la búsqueda", async () => {
  const db = openDb(":memory:");
  const describe = (id: string, text: string) => db.prepare("UPDATE jobs SET description = ? WHERE id = ?").run(text, id);
  await addJob(db, { id: "titulo", title: "Coordinadora de Gestión Cultural", region: "valparaiso" }, new Date(Date.now() - 2 * 86_400_000).toISOString());
  await addJob(db, { id: "texto", title: "Asistente administrativo", region: "valparaiso" });
  describe("texto", "Buscamos apoyo para el área de Gestión  Cultural del centro, con manejo de redes.");
  await addJob(db, { id: "museo", title: "Guía de museo", region: "valparaiso" });
  await addJob(db, { id: "santiago", title: "Gestor cultural", region: "metropolitana" });
  await addJob(db, { id: "organizacional", title: "Analista de personas", region: "valparaiso" });
  describe("organizacional", "Promover la cultura organizacional.");
  await addJob(db, { id: "viejo", title: "Gestor cultural", region: "valparaiso" }, new Date(Date.now() - 40 * 86_400_000).toISOString());
  await addJob(db, { id: "repetido", title: "Gestor cultural", region: "valparaiso" });
  db.prepare("UPDATE jobs SET duplicate_of = 'titulo' WHERE id = 'repetido'").run();
  await addJob(db, { id: "cerrado", title: "Gestor cultural", region: "valparaiso" });
  closeJob(db, "cerrado");
  const server = createApp(db, fakeEmbed, "clave-backend", null, "clave-admin").listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, key = "clave-admin") => fetch(base + path, { headers: { authorization: `Bearer ${key}` } });
  const ids = async (path: string) => ((await (await get(path)).json()).jobs as Array<{ id: string }>).map((j) => j.id);
  try {
    assert.equal((await get("/admin/jobs?q=cultural", "clave-backend")).status, 401);
    // Sin tildes ni mayúsculas, en el título o la descripción, y primero los del título. "cultural" no es "cultura".
    const res = await (await get(`/admin/jobs?q=${encodeURIComponent("gestión cultural")}&region=${encodeURIComponent("Valparaíso")}`)).json();
    assert.equal(res.region, "valparaiso");
    assert.equal(res.total, 2);
    assert.deepEqual(res.jobs.map((j: any) => [j.id, j.matched_in]), [["titulo", "title"], ["texto", "description"]]);
    assert.match(res.jobs[1].snippet, /área de Gestión Cultural del centro/);
    assert.equal(res.jobs[1].description, undefined);
    // Basta una de las frases; una palabra se busca desde su comienzo ("cultur" calza con "cultura" y "cultural").
    assert.deepEqual(await ids("/admin/jobs?q=museo&q=gestion+cultural&region=Regi%C3%B3n+V"), ["museo", "titulo", "texto"]);
    assert.deepEqual((await ids("/admin/jobs?q=cultur&region=valparaiso")).sort(), ["organizacional", "texto", "titulo"]);
    assert.deepEqual(await ids("/admin/jobs?q=useo"), []);
    // Sin región, también Santiago; con más días, el viejo; con all=1, el duplicado y el cerrado, marcados.
    assert.ok((await ids("/admin/jobs?q=gestor+cultural")).includes("santiago"));
    assert.ok((await ids("/admin/jobs?q=gestor+cultural&days=45")).includes("viejo"));
    const all = await (await get("/admin/jobs?q=gestor+cultural&region=valparaiso&all=1")).json();
    const flags = Object.fromEntries(all.jobs.map((j: any) => [j.id, [j.offerable, j.duplicate_of]]));
    assert.deepEqual(flags.repetido, [true, "titulo"]);
    assert.deepEqual(flags.cerrado, [false, null]);
    // Sin frase, todos los del filtro, del más nuevo al más viejo; y por fuente y país.
    assert.equal((await ids("/admin/jobs?region=valparaiso")).at(-1), "titulo");
    assert.equal((await ids("/admin/jobs?source=laborum&country=cl&limit=2")).length, 2);
    assert.deepEqual(await ids("/admin/jobs?source=trabajando"), []);
    assert.deepEqual(await ids("/admin/jobs?country=MX"), []);
    assert.equal((await get("/admin/jobs?country=XX")).status, 400);
  } finally {
    server.close();
  }
});

test("sin ADMIN_API_KEY la consola queda apagada", async () => {
  const server = createApp(openDb(":memory:"), fakeEmbed, "k", null, "").listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/admin/overview`, { headers: { authorization: "Bearer " } });
    assert.equal(res.status, 503);
  } finally {
    server.close();
  }
});

test("horario de envío: 8 a 19 h locales, un mensaje al día y otro ese día solo si respondió", () => {
  // 23-11-2026 en Santiago es UTC-3 (verano).
  const at = (utc: string) => new Date(utc);
  assert.equal(localNow("CL", at("2026-11-23T15:00:00Z")).hour, 12);
  assert.equal(canMessageNow({ country: "CL", last_notified_at: null }, at("2026-11-23T15:00:00Z")), true);
  assert.equal(canMessageNow({ country: "CL", last_notified_at: null }, at("2026-11-24T00:07:00Z")), false); // 21:07
  assert.equal(canMessageNow({ country: "CL", last_notified_at: null }, at("2026-11-23T10:30:00Z")), false); // 07:30
  // Ya se le escribió hoy: otro solo si respondió (lo revisa notifyAll en Vatio).
  assert.equal(canMessageNow({ country: "CL", last_notified_at: "2026-11-23T14:00:00Z" }, at("2026-11-23T15:00:00Z")), "if_replied");
  // El de ayer no cuenta: el primero del día sale sin más.
  assert.equal(canMessageNow({ country: "CL", last_notified_at: "2026-11-22T21:00:00Z" }, at("2026-11-23T11:00:00Z")), true); // 8:00
  // La misma hora UTC es otra hora local en México (UTC-6): 9:00 allá.
  assert.equal(canMessageNow({ country: "MX", last_notified_at: null }, at("2026-11-23T15:00:00Z")), true);
  assert.equal(canMessageNow({ country: "MX", last_notified_at: null }, at("2026-11-23T13:30:00Z")), false); // 07:30
});

test("fecha de publicación legible en el mensaje", () => {
  const at = new Date("2026-11-23T15:00:00Z");
  assert.equal(publishedAgo("2026-11-23 09:10", "CL", at), "hoy");
  assert.equal(publishedAgo("2026-11-22", "CL", at), "ayer");
  assert.equal(publishedAgo("2026-11-20 18:00", "CL", at), "hace 3 días");
  assert.equal(publishedAgo("2026-11-02", "CL", at), "el 02-11");
  // Desde un mes se dice cuánto hace, para que no parezca nuevo un aviso de febrero.
  assert.equal(publishedAgo("2026-10-12", "CL", at), "hace un mes");
  assert.equal(publishedAgo("2026-02-05", "CL", at), "hace 9 meses");
  assert.equal(publishedAgo("2025-09-01", "CL", at), "hace más de un año");
  assert.equal(publishedAgo(null, "CL", at), null);
  const job = { id: "a", title: "Diseñador", company: "X", location: "Viña", modality: null, salary: null, url: "https://x", published_at: new Date().toISOString().slice(0, 10), country: "CL" } as any;
  assert.match(formatMessage([job], "+56911112222"), /Publicado hoy/);
});

test("al cambiar el perfil se olvida lo aprobado con el anterior, y lo pendiente que ya no calza no sale", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "stgo", title: "Práctica contador Santiago", region: "metropolitana" });
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56955556666";
  await tools.guardar_preferencias({ phone, resumen: "contador", regiones: ["Metropolitana"] });
  // Queda un aviso de Santiago pendiente del perfil viejo...
  db.prepare("UPDATE deliveries SET status = 'pending' WHERE phone = ?").run(phone);
  await tools.guardar_preferencias({ phone, regiones: ["Valparaíso"] });
  const left = db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(phone) as { n: number };
  assert.equal(left.n, 0);
  // ...y si uno quedara igual, el envío lo revisa contra el perfil actual.
  db.prepare("INSERT INTO deliveries (phone, job_id, status, created_at) VALUES (?, 'stgo', 'pending', ?)").run(phone, now());
  const sent: string[] = [];
  const r = await notifyAll(db, async (m) => (sent.push(m.text), { status: 202 }), { ignoreSchedule: true });
  assert.equal(r.sent, 0);
  assert.deepEqual(sent, []);
  assert.equal((db.prepare("SELECT status FROM deliveries WHERE job_id = 'stgo'").get() as any).status, "rejected");
});

test("si el modelo falla, los avisos se reintentan en la próxima corrida", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  await tools.guardar_preferencias({ phone: "+56900000000", resumen: "enfermera" });
  await new Promise((r) => setTimeout(r, 5));
  await addJob(db, { id: "x", title: "Enfermera UCI" });
  const failed = await matchAll(db, async () => {
    throw new Error("timeout");
  });
  assert.equal(failed.errors.length, 1);
  assert.equal((await matchAll(db, approveAll)).pending, 1);
});

test("Computrabajo: solo las regiones que piden las personas activas", async () => {
  const slugs = (key: string, users: Array<{ regions: string[] }>) => regionsFor(key, users).map((r) => r.slug).sort();
  assert.deepEqual(slugs("computrabajo-cl", []), []);
  assert.deepEqual(slugs("computrabajo-cl", [{ regions: ["valparaiso"] }]), ["valparaiso"]);
  assert.deepEqual(slugs("computrabajo-cl", [{ regions: ["valparaiso"] }, { regions: ["metropolitana", "biobio"] }]), ["biobio", "rmetropolitana", "valparaiso"]);
  // Alguien sin regiones acepta todo su país.
  assert.equal(regionsFor("computrabajo-cl", [{ regions: ["valparaiso"] }, { regions: [] }]).length, 14);
  // La misma clave que usa el match: "CDMX" es la página "Ciudad de México DF", no "Estado de México".
  assert.deepEqual(slugs("computrabajo-mx", [{ regions: [regionOf("MX", "CDMX")!] }]), ["ciudad-de-mexico"]);
  // Sin nadie activo en el país, la corrida no le pide nada a Computrabajo.
  const res = await sources(openDb(":memory:"))["computrabajo-cl"]!.source({ maxPages: 1, isKnown: () => false });
  assert.deepEqual([res.jobs.length, res.pages, res.note], [0, 0, "0 de 14 regiones"]);
});

test("Computrabajo: una región bloqueada no detiene a las demás; si fallan todas, la fuente queda con el 403", async () => {
  const listing = `<div><article class="box_offer" data-id='74C2C0B04F7E027161373E686DCF3405' id="x">
    <h2><a class="js-o-link fc_base" href="/ofertas-de-trabajo/oferta-de-trabajo-de-asesor-74C2C0B04F7E027161373E686DCF3405#lc=ListOffers-Score-0">
      Asesor </a></h2></article></div>`;
  const detail = `<script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting", description: "Atención al cliente", datePosted: "2026-11-21", hiringOrganization: { name: "Activos" },
  })}</script>`;
  const blocked = (url: string): never => { throw new HttpError(url, 403); };
  const regions = regionsFor("computrabajo-cl", [{ regions: ["valparaiso", "biobio"] }]);
  const get = async (url: string) => (url.includes("/ofertas-de-trabajo/") ? detail : url.includes("biobio") ? blocked(url) : listing);
  const res = await computrabajo("computrabajo-cl", regions, get)({ maxPages: 1, isKnown: () => false });
  assert.deepEqual(res.jobs.map((j) => j.region), ["valparaiso"]);
  assert.match(res.note!, /^2 de 14 regiones; fallaron 1: https:\/\/cl\.computrabajo\.com\/.*biobio.* respondió 403$/);
  await assert.rejects(computrabajo("computrabajo-cl", regions, async (url) => blocked(url))({ maxPages: 1, isKnown: () => false }), /respondió 403/);
});

test("proxy: un bloqueo o un corte se reintenta por otro túnel; un 404 no", async () => {
  let calls = 0;
  let rotations = 0;
  const flaky = async () => {
    if (++calls < 3) throw new HttpError("https://x", 403);
    return "ok";
  };
  assert.equal(await withRetries(4, flaky, () => rotations++, 0), "ok");
  assert.deepEqual([calls, rotations], [3, 2]);
  calls = 0;
  await assert.rejects(withRetries(4, async () => { calls++; throw new HttpError("https://x", 404); }, () => {}, 0), /respondió 404/);
  assert.equal(calls, 1);
  calls = 0;
  // Agotados los intentos, queda el error del último: "respondió 403".
  await assert.rejects(withRetries(4, async () => { calls++; throw new HttpError("https://x", 403); }, () => {}, 0), /^Error: https:\/\/x respondió 403$/);
  assert.equal(calls, 4);
  assert.ok(retryable(new Error("fetch failed")) && retryable(new HttpError("https://x", 502)) && !retryable(new HttpError("https://x", 410)));
});

test("un perfil que pide una región que nadie pedía la trae en segundo plano", async () => {
  const db = openDb(":memory:");
  const calls: string[][] = [];
  const tools = createTools(db, fakeEmbed, null, {
    profileSaved: (old, user) => calls.push(newRegions(db, old, user)?.regions.map((r) => r.slug) ?? []),
  });
  await tools.guardar_preferencias({ phone: "+56911112222", resumen: "vendedor", regiones: ["Valparaíso"] });
  // Otra persona en la misma región: la corrida ya la recorre.
  await tools.guardar_preferencias({ phone: "+56933334444", resumen: "cajero", regiones: ["Valparaíso"] });
  // Sumar una región nueva la trae; cambiar otra cosa del perfil no.
  await tools.guardar_preferencias({ phone: "+56933334444", regiones: ["Valparaíso", "Biobío"] });
  await tools.guardar_preferencias({ phone: "+56933334444", resumen: "cajero de supermercado" });
  // Mientras estuvo en pausa nadie pedía Biobío: al reanudar se trae.
  await tools.pausar_avisos({ phone: "+56933334444", pausar: true });
  // Vatio no manda `pausar: false`: si no viene, es reanudar.
  await tools.pausar_avisos({ phone: "+56933334444" });
  // Sin regiones: todo el país, menos lo que ya se recorre.
  await tools.guardar_preferencias({ phone: "+56955556666", resumen: "bodeguero" });
  assert.deepEqual(calls.slice(0, 5), [["valparaiso"], [], ["biobio"], [], ["biobio"]]);
  assert.equal(calls[5]!.length, 12);
});

test("un mensaje automático al día, y otro el mismo día solo si respondió al anterior", async () => {
  const db = openDb(":memory:");
  const phone = "+56977778888";
  await createTools(db, fakeEmbed, null).guardar_preferencias({ phone, resumen: "contador" });
  const pend = async (id: string) => {
    await addJob(db, { id, title: `Contador ${id}` });
    db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, ?, 1, 'pending', ?)").run(phone, id, now());
  };
  // En Santiago es UTC-3: 12:00Z son las 9:00.
  let nextId = 100;
  const send: Sender = async () => ({ status: 202, mode: "text", id: nextId++ });
  const answered = new Set<number>();
  const asked: number[] = [];
  const replied: Replied = async (id) => (asked.push(id), answered.has(id));
  const run = (utc: string) => notifyAll(db, send, { at: new Date(utc), replied });
  const notifiedAt = (utc: string) => db.prepare("UPDATE users SET last_notified_at = ? WHERE phone = ?").run(utc, phone);

  await pend("a");
  assert.equal((await run("2026-11-23T12:00:00Z")).sent, 1);
  assert.deepEqual(asked, []);
  notifiedAt("2026-11-23T12:00:00Z");

  // Aparece otro, pero no respondió al de la mañana: espera.
  await pend("b");
  assert.equal((await run("2026-11-23T12:30:00Z")).waiting, 1);
  assert.deepEqual(asked, [100]);
  // Respondió: la conversación está tibia y sale en la corrida siguiente.
  answered.add(100);
  assert.equal((await run("2026-11-23T13:00:00Z")).sent, 1);
  notifiedAt("2026-11-23T13:00:00Z");

  // A ese no respondió: el siguiente espera hasta mañana, y mañana sale. Se le pregunta igual a Vatio, para contar los
  // mensajes seguidos sin respuesta.
  await pend("c");
  assert.equal((await run("2026-11-23T19:00:00Z")).waiting, 1);
  assert.deepEqual(asked, [100, 100, 101]);
  assert.equal((await run("2026-11-24T11:00:00Z")).sent, 1);
  assert.deepEqual(asked, [100, 100, 101, 101]);
  notifiedAt("2026-11-24T11:00:00Z");

  // Un mensaje de antes de guardar su id cuenta como sin respuesta, sin preguntarle a Vatio.
  db.prepare("UPDATE users SET last_message_id = NULL WHERE phone = ?").run(phone);
  await pend("d");
  assert.equal((await run("2026-11-24T15:00:00Z")).waiting, 1);
  assert.equal(asked.length, 4);
  // Si Vatio falla al leer el mensaje, también espera, y el error queda en el resultado.
  db.prepare("UPDATE users SET last_message_id = 102 WHERE phone = ?").run(phone);
  const failing = await notifyAll(db, send, { at: new Date("2026-11-24T15:00:00Z"), replied: async () => { throw new Error("Vatio 500"); } });
  assert.equal(failing.waiting, 1);
  assert.deepEqual(failing.errors, ["Vatio 500"]);
});

test("una base de antes pierde las columnas de las frecuencias y conserva lo demás", () => {
  const path = join(mkdtempSync(join(tmpdir(), "chambeando-")), "old.db");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE users (phone TEXT PRIMARY KEY, country TEXT NOT NULL, summary TEXT NOT NULL, roles TEXT NOT NULL DEFAULT '[]',
    regions TEXT NOT NULL DEFAULT '[]', modalities TEXT NOT NULL DEFAULT '[]', exclude TEXT NOT NULL DEFAULT '[]', embedding BLOB,
    active INTEGER NOT NULL DEFAULT 1, frequency TEXT NOT NULL DEFAULT 'apenas', notify_hour INTEGER, matched_until TEXT NOT NULL,
    last_template_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, name TEXT, min_salary INTEGER)`);
  old.prepare("INSERT INTO users (phone, country, summary, frequency, notify_hour, matched_until, created_at, updated_at) VALUES (?, 'CL', 'contador', 'semanal', 16, ?, ?, ?)")
    .run("+56911112222", now(), now(), now());
  old.close();
  const db = openDb(path);
  const cols = (db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name);
  for (const gone of ["frequency", "notify_hour", "last_template_at"]) assert.ok(!cols.includes(gone), gone);
  assert.equal((db.prepare("SELECT summary FROM users").get() as { summary: string }).summary, "contador");
});

test("el mensaje automático ofrece los avisos que no caben", () => {
  const phone = "+56977778888";
  const job = { id: "a", title: "Diseñador", company: "X", location: "Viña", modality: null, salary: null, url: "https://x", published_at: null, country: "CL" } as any;
  assert.match(formatMessage([job], phone, 4), /Tengo 4 avisos más para ti/);
  assert.doesNotMatch(formatMessage([job], phone), /más para ti/);
});

const gobPosting = (over: Record<string, unknown> = {}, id = "desarrollador-junior-magnet-santiago") => ({
  id,
  type: "job",
  attributes: {
    title: "Desarrollador Full-Stack Junior ",
    description_headline: "Requisitos mínimos",
    description: "<ul><li>Entre 0 y 2 años de experiencia</li></ul>",
    functions_headline: "Propósito del cargo",
    functions: "<p>Construir y mantener <b>features</b></p>",
    benefits: null,
    remote_modality: "hybrid",
    countries: ["Chile"],
    min_salary: 1600,
    max_salary: 1900,
    published_at: 1795469057,
    company: { data: { id: 1517, type: "company", attributes: { name: "Magnet" } } },
    modality: { data: { id: 1, type: "modality", attributes: { name: "Full time" } } },
    seniority: { data: { id: 2, type: "seniority", attributes: { name: "Junior" } } },
    location_cities: { data: [{ id: 1, type: "location_city", attributes: { name: "Santiago", country: "Chile" } }] },
    ...over,
  },
  links: { public_url: `https://www.getonbrd.com/jobs/${id}` },
});

test("Get on Board: convierte un aviso, con el sueldo en dólares como texto", () => {
  const job = getonboardJob("CL", gobPosting())!;
  assert.equal(job.id, "getonboard-cl:desarrollador-junior-magnet-santiago");
  assert.equal(job.source, "getonboard");
  assert.equal(job.url, "https://www.getonbrd.com/jobs/desarrollador-junior-magnet-santiago");
  assert.deepEqual([job.title, job.company, job.location, job.region, job.modality], ["Desarrollador Full-Stack Junior", "Magnet", "Santiago, Chile", "metropolitana", "hibrido"]);
  assert.equal(jobKind(job.job_type, job.title), "full_time");
  // El sueldo de Get on Board es bruto en dólares: no entra en `salary` (moneda local) para no filtrar mal.
  assert.equal(job.salary, null);
  assert.match(job.description, /^Sueldo bruto: US\$1,600 a US\$1,900 al mes\.\n\nExperiencia: Junior\.\n\nRequisitos mínimos\nEntre 0 y 2 años/);
  assert.equal(job.published_at, new Date(1795469057 * 1000).toISOString());
  // Remoto: sirve en cualquier región; se ofrece en todos los países que busquen.
  const remote = gobPosting({ countries: ["Remote"], remote_modality: "remote_local", location_cities: { data: [] } }, "qa-remote");
  assert.ok(availableIn("CO", remote));
  assert.deepEqual(
    (({ region, modality, location }) => ({ region, modality, location }))(getonboardJob("CO", remote)!),
    { region: null, modality: "remoto", location: null },
  );
  assert.ok(!availableIn("CL", gobPosting({ countries: ["Uruguay"] })));
  // Una ciudad que no es una región conocida no inventa región.
  assert.equal(getonboardJob("CO", gobPosting({ countries: ["Colombia"], remote_modality: "no_remote", location_cities: { data: [{ attributes: { name: "Medellín", country: "Colombia" } }] } }))!.region, null);
  assert.equal(getonboardJob("CO", gobPosting({ countries: ["Colombia"], location_cities: { data: [{ attributes: { name: "Bogotá", country: "Colombia" } }] } }))!.region, "bogota");
  assert.equal(getonboardJob("CL", { id: "x", attributes: {} }), null);
  // El mensaje dice de qué portal viene el aviso y muestra el sueldo en dólares.
  const text = formatMessage([{ ...job, published_at: new Date().toISOString() } as any], "+56911112222");
  assert.match(text, /Sueldo bruto: US\$1,600 a US\$1,900 al mes\./);
  assert.match(text, /Publicado hoy en Get on Board/);
});

test("Get on Board: recorre todas las páginas y, con el listado entero, deja de ofrecer lo que se cerró", async () => {
  const pages: Record<number, unknown> = {
    1: { data: [gobPosting({}, "a"), gobPosting({ countries: ["Uruguay"] }, "uy")], meta: { total_pages: 2 } },
    2: { data: [gobPosting({}, "b")], meta: { total_pages: 2 } },
  };
  const urls: string[] = [];
  const get = async (url: string) => (urls.push(url), pages[Number(new URL(url).searchParams.get("page"))]);
  const full = await getonboard("CL", get)({ maxPages: 10, isKnown: (id) => id === "getonboard-cl:a" });
  assert.deepEqual(full.jobs.map((j) => j.id), ["getonboard-cl:b"]);
  assert.deepEqual(full.listed, ["getonboard-cl:a", "getonboard-cl:b"]);
  assert.match(urls[0]!, /country_code=cl&per_page=120&page=1&expand=/);
  // Sin recorrer todo, no se sabe qué se cerró.
  const partial = await getonboard("CL", get)({ maxPages: 1, isKnown: () => false });
  assert.equal(partial.listed, undefined);

  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56966667777";
  await tools.guardar_preferencias({ phone, resumen: "desarrollador junior" });
  const source = (listed: string[], jobs = [] as NewJob[]) => async () => ({ jobs, pages: 1, invalid: 0, listed });
  await ingest(db, fakeEmbed, { "getonboard-cl": { source: source(["getonboard-cl:a", "getonboard-cl:b"], [getonboardJob("CL", gobPosting({}, "a"))!, getonboardJob("CL", gobPosting({ title: "Analista de datos" }, "b"))!]), maxPages: 1 } });
  db.prepare("INSERT INTO deliveries (phone, job_id, status, created_at) VALUES (?, 'getonboard-cl:b', 'pending', ?)").run(phone, now());
  const report = await ingest(db, fakeEmbed, { "getonboard-cl": { source: source(["getonboard-cl:a"]), maxPages: 1 } });
  assert.equal(report["getonboard-cl"]!.closed, 1);
  const b = db.prepare("SELECT embedding FROM jobs WHERE id = 'getonboard-cl:b'").get() as { embedding: unknown };
  assert.equal(b.embedding, null);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE job_id = 'getonboard-cl:b'").get() as { n: number }).n, 0);
  assert.notEqual((db.prepare("SELECT embedding FROM jobs WHERE id = 'getonboard-cl:a'").get() as { embedding: unknown }).embedding, null);
});

const bneOferta = (over: Record<string, unknown> = {}) => ({
  id: 1604678,
  codigoOferta: "2026-157353",
  empresario: { idEmpresario: 121682, nombreComercial: "Gepys ", logotipo: "iVBOR..." },
  nombrePuesto: "Técnico/a en Enfermería Arsenalero/a",
  region: { id: 378, nombre: "Metropolitana" },
  comuna: { id: 1135, nombre: "Estación Central" },
  rangoSalarial: { id: 3, nombre: "$610.001 - $760.000" },
  jornadaLaboral: { id: 9, nombre: "Jornada Completa" },
  fechaPublicacion: "2026-11-24",
  descripcion: "Funciones:\n•\tVigilar al paciente.\n\nRequisitos:\n•\tTitulado TENS.",
  esEnadi: false,
  ...over,
});

test("BNE: convierte un aviso, con el rango de sueldo como texto y el tope para el filtro", () => {
  const job = bneJob(bneOferta())!;
  assert.equal(job.id, "bne:1604678");
  assert.equal(job.url, "https://www.bne.gob.cl/ofertas/1604678");
  assert.deepEqual([job.company, job.location, job.region, job.job_type], ["Gepys", "Estación Central, Metropolitana", "metropolitana", "Jornada Completa"]);
  assert.equal(jobKind(job.job_type, job.title), "full_time");
  // El filtro de sueldo mínimo mira el tope: un aviso de hasta $760.000 sirve a quien pide $700.000.
  assert.equal(job.salary, 760000);
  const user = { regions: [], modalities: [], modality_regions: {}, exclude: [], job_kinds: [] as JobKind[], first_job: null, localities: [] };
  assert.ok(passesFilters({ ...user, min_salary: 700000 }, job));
  assert.ok(!passesFilters({ ...user, min_salary: 800000 }, job));
  assert.match(job.description, /^Sueldo: \$610\.001 a \$760\.000\.\n\nFunciones:\n• Vigilar al paciente\./);
  // El mensaje muestra el rango, no el tope solo, y dice de dónde viene.
  const text = formatMessage([{ ...job, published_at: new Date().toISOString() } as any], "+56911112222");
  assert.match(text, /Sueldo: \$610\.001 a \$760\.000\./);
  assert.doesNotMatch(text, /Sueldo: \$760/);
  assert.match(text, /Publicado hoy en la Bolsa Nacional de Empleo/);
  // Lo mismo ve el agente en `sueldo`; un sueldo de una sola cifra va igual, como texto.
  assert.equal(salaryLine(job), "Sueldo: $610.001 a $760.000.");
  assert.match(salaryLine({ salary: 760000, description: "Funciones: vigilar." })!, /^Sueldo: \$760[.,]000$/);
  // Sin tope no hay cifra, para no descartar un aviso que podría pagar lo pedido.
  assert.deepEqual(salaryOf("Más de $3.000.000"), { salary: null, line: "Sueldo: más de $3.000.000." });
  assert.deepEqual(salaryOf("Menos de $460.000"), { salary: 460000, line: "Sueldo: hasta $460.000." });
  assert.deepEqual(salaryOf("A convenir"), { salary: null, line: null });
  assert.equal(bneJob(bneOferta({ rangoSalarial: null, empresario: null }))?.salary, null);
  assert.equal(bneJob(bneOferta({ nombrePuesto: " " })), null);
});

test("BNE: recorre del más nuevo al más viejo y para en la primera página sin nada nuevo", async () => {
  const pages: Record<string, unknown> = {
    0: { content: [bneOferta({ id: 3 }), bneOferta({ id: 2 }), { id: "roto" }], totalPages: 3, last: false },
    1: { content: [bneOferta({ id: 1 })], totalPages: 3, last: false },
    2: { content: [bneOferta({ id: 0 })], totalPages: 3, last: true },
  };
  const urls: string[] = [];
  const get = async (url: string) => (urls.push(url), pages[new URL(url).searchParams.get("page")!]);
  const res = await bne(get)({ maxPages: 10, isKnown: (id) => id === "bne:1" });
  assert.deepEqual(res.jobs.map((j) => j.id), ["bne:3", "bne:2"]);
  assert.equal(res.invalid, 1);
  assert.equal(urls.length, 2);
  assert.match(urls[0]!, /\/api\/ofertas\/busqueda\?page=0&size=50$/);
});

/** Una página del buscador de Magneto: el payload RSC partido en dos `push`, con la descripción como texto aparte. */
function magnetoHtml(rows: unknown[], texts: Record<string, string>): string {
  const tRows = Object.entries(texts).map(([id, t]) => `${id}:T${Buffer.byteLength(t).toString(16)},${t}`).join("");
  const payload = `0:["$","div",null,{}]\n${tRows}5:{"algorithm":"x","totalRows":2,"rows":${JSON.stringify(rows)}}\n`;
  const cut = 31;
  return [payload.slice(0, cut), payload.slice(cut)]
    .map((p) => `<script>self.__next_f.push([1,${JSON.stringify(p)}])</script>`)
    .join("");
}

const magnetoRow = (over: Record<string, unknown> = {}) => ({
  id: 1150446,
  title: "AUXILIAR DE REFRIGERACIÓN\tMEDELLIN",
  jobSlug: "auxiliar-de-refrigeracion-medellin-1150446",
  status: "published",
  cities: ["Medellín", "Envigado"],
  departments: ["Antioquia"],
  salary: 2050000,
  minSalary: 2050000,
  maxSalary: 2400000,
  toAgree: false,
  currencyCode: "COP",
  description: "$1a",
  companyName: "Frío SAS",
  confidential: false,
  publishDate: "2026-11-24T17:51:31.711Z",
  contractOrder: { id: 2, name: "Por obra o labor", order: 2 },
  isRemote: false,
  experienceMonthsNumber: 6,
  educationLevel: [{ id: 1, name: "Técnico", order: 2 }],
  ...over,
});

test("Magneto: lee los avisos del payload de Next.js, con la descripción aparte", () => {
  // Texto con caracteres de varios bytes: el largo de la fila T va en bytes UTF-8.
  const html = magnetoHtml(
    [
      magnetoRow(),
      magnetoRow({ id: 2, jobSlug: "aprendiz-2", title: "Aprendiz SST", description: "$$5 de propina", confidential: true, companyName: "Confidencial", toAgree: true, contractOrder: { name: "Contrato de aprendizaje" }, cities: ["Bogotá, D.C.", "Soacha"], departments: ["Bogotá D.C.", "Cundinamarca"], experienceMonthsNumber: 0, isRemote: true }),
    ],
    { "1a": "<p>Técnico en refrigeración – mínimo 6 meses 📌</p><ul><li>Salario: $2.050.000</li></ul>" },
  );
  const [a, b] = magnetoPage(html).map(magnetoJob);
  assert.equal(a!.id, "magneto:1150446");
  assert.equal(a!.url, "https://www.magneto365.com/co/empleos/auxiliar-de-refrigeracion-medellin-1150446");
  assert.deepEqual([a!.title, a!.company, a!.location, a!.region], ["AUXILIAR DE REFRIGERACIÓN MEDELLIN", "Frío SAS", "Medellín, Envigado, Antioquia", "antioquia"]);
  assert.equal(a!.salary, 2400000);
  assert.equal(a!.description, "Sueldo: $2.050.000 a $2.400.000.\n\nExperiencia: 6 meses.\n\nEstudios: Técnico.\n\nTécnico en refrigeración – mínimo 6 meses 📌\nSalario: $2.050.000");
  assert.equal(a!.published_at, "2026-11-24T17:51:31.711Z");
  // Confidencial, a convenir, contrato de aprendizaje (la práctica en Colombia) y remoto o híbrido.
  assert.deepEqual([b!.company, b!.salary, b!.location, b!.region, b!.modality], [null, null, "Bogotá, D.C., Soacha", "bogota", null]);
  assert.equal(jobKind(b!.job_type, b!.title), "practica");
  assert.equal(b!.description, "Modalidad: remoto o híbrido.\n\nSin experiencia.\n\nEstudios: Técnico.\n\n$5 de propina");
  assert.equal(magnetoJob({ id: 3, title: "Sin slug" }), null);
  assert.deepEqual(magnetoPage("<html>sin payload</html>"), []);
});

test("Magneto: pagina por ruta, sin \"?\", y para en la primera página sin nada nuevo", async () => {
  const pages: Record<string, string> = {
    [magnetoUrl(1)]: magnetoHtml([magnetoRow({ id: 30, jobSlug: "a-30" }), magnetoRow({ id: 20, jobSlug: "a-20" })], { "1a": "<p>Texto</p>" }),
    [magnetoUrl(2)]: magnetoHtml([magnetoRow({ id: 10, jobSlug: "a-10" })], { "1a": "<p>Texto</p>" }),
  };
  const urls: string[] = [];
  const get = async (url: string) => (urls.push(url), pages[url]!);
  const res = await magneto(get)({ maxPages: 25, isKnown: (id) => id === "magneto:10" });
  assert.deepEqual(res.jobs.map((j) => j.id), ["magneto:30", "magneto:20"]);
  assert.deepEqual(urls, [
    "https://www.magneto365.com/co/trabajos/buscar",
    "https://www.magneto365.com/co/trabajos/buscar/pagina-2",
  ]);
  assert.equal(res.note, undefined);
  // Si cada página repite la primera (como `?paginator[page]=N`, que el servidor ignora), para en la segunda y lo dice.
  const same = await magneto(async () => pages[magnetoUrl(1)]!)({ maxPages: 25, isKnown: () => false });
  assert.deepEqual([same.jobs.length, same.pages], [2, 2]);
  assert.match(same.note!, /la página 2 repite la anterior/);
  // Una primera página sin avisos es un cambio en la página: la fuente queda con error.
  await assert.rejects(magneto(async () => "<html></html>")({ maxPages: 1, isKnown: () => false }), /no trae avisos/);
});

const ctItem = (id: string, title = "VENDEDOR / BODEGUERO CON LICENCIA CLASE&#8230;") => `<div class="job-item with-thumb destacado no-hover ">
    <div class="col-sm-12 px-0" onclick="window.location.href='https://www.chiletrabajos.cl/trabajo/aviso-${id}';">
        <h2 class="title overflow-hidden">
            <a href="https://www.chiletrabajos.cl/trabajo/aviso-${id}" class="font-weight-bold">${title}</a>
        </h2>
        <h3 class="meta">Construtubos, <a href="https://www.chiletrabajos.cl/ciudad/santiago.html">Santiago</a></h3>
    </div></div>`;

// Como lo escribe el listado filtrado por fecha; el completo dice "Se han encontrado N trabajos".
const ctListing = (total: number, ids: string[]) =>
  `<div class="titulo"> <h1 class="font-weight-bold"> Trabajos </h1> </div> <div class="title-lines"> <h2 class="">${total} Trabajos </h2> </div>${ids.map((id) => ctItem(id)).join("")}`;

const ctDetail = (fields: Record<string, unknown>) => `<script type="application/ld+json">{"@type":"BreadcrumbList"}</script>
  <script type='application/ld+json'>${JSON.stringify({ "@context": "https://schema.org/", "@type": "JobPosting", ...fields })}</script>`;

const ctPosting = {
  baseSalary: { "@type": "MonetaryAmount", currency: "CLP", value: { "@type": "QuantitativeValue", Value: "650000", unitText: "MONTH" } },
  datePosted: "2026-11-24 09:39:24",
  hiringOrganization: { "@type": "Organization", name: "CONSTRUTUBOS" },
  industry: "Ventas / Comercial",
  jobLocation: { address: { addressLocality: "Santiago", addressRegion: "RM", addressCountry: "CL" } },
  employmentType: "FULL_TIME",
  title: "VENDEDOR / BODEGUERO CON LICENCIA CLASE B (RUBRO FERRETERÍA)",
  description: "Descripción del cargo:\r\nAtención en mesón y bodega.\r\n\r\n•\tModalidad: Presencial.\r\n•\tRenta líquida: $650.000.",
};

test("Chiletrabajos: lee el listado HTML y el JSON-LD del aviso", () => {
  const { total, items } = chiletrabajosListing(ctListing(638, ["3937582"]) + `<div class="job-item"><p>sin enlace</p></div>`);
  assert.equal(total, 638);
  assert.deepEqual(items, [{
    id: "3937582",
    url: "https://www.chiletrabajos.cl/trabajo/aviso-3937582",
    title: "VENDEDOR / BODEGUERO CON LICENCIA CLASE…",
  }]);
  assert.equal(chiletrabajosListing("<html>bloqueado</html>").total, null);
  assert.equal(chiletrabajosListing(`<h2 class="">Se han encontrado 34270 trabajos </h2>`).total, 34270);
  assert.equal(chiletrabajosListing(ctListing(0, [])).total, 0);

  const job = chiletrabajosJob(items[0]!, ctDetail(ctPosting))!;
  assert.equal(job.id, "chiletrabajos:3937582");
  assert.equal(job.source, "chiletrabajos");
  assert.equal(job.country, "CL");
  // El título completo sale del detalle; el del listado viene cortado.
  assert.equal(job.title, "VENDEDOR / BODEGUERO CON LICENCIA CLASE B (RUBRO FERRETERÍA)");
  assert.deepEqual([job.company, job.location, job.region, job.modality], ["CONSTRUTUBOS", "Santiago, Metropolitana", "metropolitana", "presencial"]);
  assert.equal(job.salary, 650000);
  assert.equal(jobKind(job.job_type, job.title), "full_time");
  assert.equal(job.description, "Descripción del cargo:\nAtención en mesón y bodega.\n• Modalidad: Presencial.\n• Renta líquida: $650.000.");
  assert.equal(job.published_at, "2026-11-24 09:39:24");

  // Empresa anónima, sueldo a convenir (0), región por su código y jornada doble.
  const other = chiletrabajosJob(items[0]!, ctDetail({
    ...ctPosting,
    hiringOrganization: { name: "ANÓNIMO" },
    baseSalary: { currency: "CLP", value: { Value: 0, unitText: "MONTH" } },
    jobLocation: { address: { addressLocality: "Concepción", addressRegion: "BI" } },
    employmentType: "PART_TIME, FULL_TIME",
  }))!;
  assert.deepEqual([other.company, other.salary, other.location, other.region], [null, null, "Concepción, Biobío", "biobio"]);
  // Con las dos jornadas sirve para quien busca cualquiera de ellas.
  assert.equal(jobKind(other.job_type, other.title), null);
  for (const [code, region] of [["AP", "arica"], ["LI", "ohiggins"], ["NB", "nuble"], ["AR", "araucania"], ["LR", "los-rios"], ["AI", "aysen"]]) {
    const j = chiletrabajosJob(items[0]!, ctDetail({ ...ctPosting, jobLocation: { address: { addressLocality: "X", addressRegion: code } } }));
    assert.equal(j?.region, region, code);
  }
  assert.equal(chiletrabajosJob(items[0]!, ctDetail({ ...ctPosting, hiringOrganization: { name: "Empresa confidencial" } }))?.company, null);
  // Las prácticas son una categoría y se publican como FULL_TIME.
  const practice = chiletrabajosJob(items[0]!, ctDetail({ ...ctPosting, title: "Asistente de TI", industry: "Prácticas profesionales" }))!;
  assert.equal(jobKind(practice.job_type, practice.title), "practica");
  // Sin JSON-LD no hay aviso.
  assert.equal(chiletrabajosJob(items[0]!, "<html>sin datos</html>"), null);
  // Un salto de línea sin escapar dentro del JSON no lo invalida.
  const raw = `<script type='application/ld+json'>{"@type":"JobPosting","title":"Bodeguero","description":"Línea 1
línea 2"}</script>`;
  assert.equal(chiletrabajosJob(items[0]!, raw)?.title, "Bodeguero");
});

test("Chiletrabajos: recorre todo el listado de hoy, salta lo conocido y respeta el tope de detalles", async () => {
  const pages: Record<string, string> = {
    [listingUrl(1, 1)]: ctListing(35, ["1", "2", "3"]),
    [listingUrl(1, 2)]: ctListing(35, ["3", "4", "5"]),
  };
  const urls: string[] = [];
  const get = async (url: string) => {
    urls.push(url);
    if (url.endsWith("aviso-4")) throw new Error("404");
    return pages[url] ?? ctDetail({ ...ctPosting, title: `Aviso ${url.split("-").pop()}` });
  };
  const at10 = () => new Date("2026-11-24T13:00:00Z"); // 10:00 en Chile
  const pause = async () => {};
  const run = await chiletrabajos({ get, now: at10, pause })({ maxPages: 10, isKnown: (id) => id === "chiletrabajos:1" });
  // El 1 ya se conocía, el 3 se repite en la página 2 y el 4 falló.
  assert.deepEqual(run.jobs.map((j) => j.id), ["chiletrabajos:2", "chiletrabajos:3", "chiletrabajos:5"]);
  assert.equal(run.invalid, 1);
  assert.equal(run.pages, 2);
  assert.equal(run.note, "hoy: 2 de 2 páginas");
  assert.equal(urls[0], "https://www.chiletrabajos.cl/encuentra-un-empleo?fecha=1&f=2");
  assert.ok(urls.includes("https://www.chiletrabajos.cl/encuentra-un-empleo/30?fecha=1&f=2"));

  // Con tope, deja de pedir y lo que falta queda para la próxima corrida.
  const capped = await chiletrabajos({ get, now: at10, pause, maxDetails: 1 })({ maxPages: 10, isKnown: () => false });
  assert.deepEqual(capped.jobs.map((j) => j.id), ["chiletrabajos:1"]);
  assert.equal(capped.pages, 1);
  assert.match(capped.note!, /tope de 1 detalles/);

  // Antes de las 2 de la mañana se recorre desde ayer.
  urls.length = 0;
  const night = await chiletrabajos({ get: async (url) => (urls.push(url), ctListing(0, [])), now: () => new Date("2026-11-24T04:00:00Z"), pause })(
    { maxPages: 10, isKnown: () => false },
  );
  assert.deepEqual(urls, ["https://www.chiletrabajos.cl/encuentra-un-empleo?fecha=2&f=2"]);
  assert.equal(night.jobs.length, 0);

  // Desde las 21 de Chile, en UTC ya es mañana y el "hoy" del portal viene vacío: también desde ayer. Un listado con 0
  // avisos trae igual los destacados.
  urls.length = 0;
  const evening = await chiletrabajos({
    get: async (url) => (urls.push(url), url.includes("encuentra-un-empleo") ? ctListing(0, ["9"]) : ctDetail(ctPosting)),
    now: () => new Date("2026-11-25T01:42:00Z"), // 22:42 del 24 en Chile
    pause,
  })({ maxPages: 10, isKnown: () => false });
  assert.equal(urls[0], "https://www.chiletrabajos.cl/encuentra-un-empleo?fecha=2&f=2");
  assert.deepEqual(evening.jobs.map((j) => j.id), ["chiletrabajos:9"]);
  assert.equal(evening.note, "desde ayer: 1 de 1 páginas");

  // Una página que no es el listado (bloqueo o cambio del HTML) deja la fuente con error.
  await assert.rejects(
    chiletrabajos({ get: async () => "<html>Access denied</html>", now: at10, pause })({ maxPages: 10, isKnown: () => false }),
    /no trae el listado/,
  );
});

// Una convocatoria del listado de Empleos Públicos (`/apiConvocatorias.ashx`), con sus campos tal como vienen.
const epItem = (over: Record<string, unknown> = {}) => ({
  "Ministerio": "Ministerio de Obras Públicas",
  "Institución / Entidad": "Dirección de Vialidad / Dirección Regional de Vialidad Región Metropolitana de Santiago",
  "Cargo": "OPERADOR(A) DE MAQUINARIA PESADA - CÓDIGO: ST-16-2270",
  "Nº de Vacantes": "1",
  "Área de Trabajo": "Area para cumplir misión institucional",
  "Región": "Región Metropolitana de Santiago",
  "Ciudad": "Puente Alto",
  "Tipo de Vacante": "Contrata",
  "Renta Bruta": "740559,00",
  "Fecha Inicio": "30/11/2026 0:00:00",
  "Fecha Cierre Convocatoria": "04/12/2026 23:59:00",
  "url": "https://www.empleospublicos.cl/pub/convocatorias/convpostularavisoTrabajo.aspx?i=145105&c=0&j=0&tipo=convpostularavisoTrabajo",
  "Tipo postulacion": "Postulacion en linea",
  "Cargo Profesional": "Auxiliares",
  "esPrimerEmpleo": false,
  "TipoTxt": "Empleos P&uacute;blicos",
  "Priorizado": "False",
  "EstadoInferencia": "Abierta",
  ...over,
});

// La ficha, acortada: las secciones del cargo, y las de siempre (condiciones generales, requisitos de la ley).
const epFicha = `<html><head><script>var plantilla = "<h2>no es una sección</h2>";</script><style>h3 { color: red }</style></head><body>
<div class="detail-template__hero-titleblock"><h1 id="detail-title"> <span id="lblAvisoTrabajo">OPERADOR(A) DE MAQUINARIA PESADA - CÓDIGO: ST-16-2270</span> </h1></div>
<section class="detail-template-card"><div class="detail-template__module-head"><h2 id="otros-vacantes-title">Vacantes/Requisitos</h2></div>
<div class="detail-template__subsection"><h3>Condiciones</h3><p><span style="font-size:12pt"><strong>Calidad Jur&iacute;dica o Contractual a Contrata, Estamento Auxiliar, Grado 19&ordm; EUS.</strong></span></p></div>
<div class="detail-template__subsection"><h3>Condiciones Generales</h3><p>La Direcci&oacute;n de Vialidad ha adaptado los Procesos de Selecci&oacute;n.</p></div></section>
<section><h2>Descripción del Cargo</h2>
<div><h3>Funciones del Cargo</h3><ul><li>Inspeccionar y chequear los sistemas de la maquinaria.</li><li>Poner en funcionamiento la maquinaria.</li></ul></div>
<div><h3>Objetivo del cargo</h3><p>Operar maquinaria pesada en faenas de conservaci&oacute;n de caminos.</p></div></section>
<section><h2>Perfil de la Función</h2>
<div><h3>Formación Educacional</h3><p>Licencia de Ense&ntilde;anza Media o equivalente.</p></div>
<div><h3>Experiencia sector público / sector privado</h3><p>Experiencia laboral m&iacute;nima de 2&nbsp;a&ntilde;os.</p></div>
<div><h3>Competencias</h3><p>ORIENTACIÓN AL CLIENTE</p></div></section>
<h3>Requisitos Generales</h3><p>Requisitos exigidos para ingresar a la Administraci&oacute;n P&uacute;blica.</p>
</body></html>`;

test("Empleos Públicos: convierte una convocatoria con lo que dice de ella su ficha", () => {
  const listed = toListed(epItem())!;
  const job = epJob(listed, epFicha);
  assert.equal(job.id, "empleospublicos:145105");
  assert.equal(job.url, "https://www.empleospublicos.cl/pub/convocatorias/convpostularavisoTrabajo.aspx?i=145105&c=0&j=0&tipo=convpostularavisoTrabajo");
  assert.deepEqual([job.source, job.country, job.title], ["empleospublicos", "CL", "OPERADOR(A) DE MAQUINARIA PESADA - CÓDIGO: ST-16-2270"]);
  assert.equal(job.company, "Dirección de Vialidad / Dirección Regional de Vialidad Región Metropolitana de Santiago");
  assert.deepEqual([job.location, job.region], ["Puente Alto, Región Metropolitana de Santiago", "metropolitana"]);
  assert.deepEqual([job.salary, job.job_type, job.published_at], [740559, "Contrata", "2026-11-30"]);
  // Lo que exige va antes que las funciones; lo que es igual en todas las fichas no va.
  assert.equal(job.description, [
    "Sueldo bruto: $740.559.\nContrata · Auxiliares. Postulación hasta el 04/12/2026 a las 23:59.",
    "Objetivo del cargo:\nOperar maquinaria pesada en faenas de conservación de caminos.",
    "Formación Educacional:\nLicencia de Enseñanza Media o equivalente.",
    "Experiencia sector público / sector privado:\nExperiencia laboral mínima de 2 años.",
    "Funciones del Cargo:\nInspeccionar y chequear los sistemas de la maquinaria.\nPoner en funcionamiento la maquinaria.",
    "Condiciones:\nCalidad Jurídica o Contractual a Contrata, Estamento Auxiliar, Grado 19º EUS.",
  ].join("\n\n"));
  // El mensaje muestra la renta como bruta.
  assert.equal(salaryLine(job), "Sueldo bruto: $740.559.");

  // Sin renta, en varias regiones, sin experiencia, de jornada parcial y con una ficha que no trae las secciones.
  const other = epJob(toListed(epItem({
    "Cargo": "Médico Cirujano Oftalmólogo 22hrs.", "Renta Bruta": "0,00", "Región": "Varias Regiones", "Ciudad": "Ciudades indicadas",
    "Institución / Entidad": "Defensoría Penal Pública / ", "Área de Trabajo": "Salud", "esPrimerEmpleo": true,
  }))!, "<html>otra cosa</html>");
  assert.deepEqual([other.salary, other.region, other.company], [null, null, "Defensoría Penal Pública"]);
  assert.equal(jobKind(other.job_type, other.title), "part_time");
  assert.equal(other.description, "Contrata · Auxiliares · Salud. Postulación hasta el 04/12/2026 a las 23:59. No pide experiencia.");
  for (const [name, key] of [["Región del Libertador Gral. Bernardo O’Higgins", "ohiggins"], ["Región de Aysén del General Carlos Ibáñez del Campo", "aysen"],
    ["Región de Magallanes y de la Antártica Chilena", "magallanes"], ["Región de Arica y Parinacota", "arica"], ["Región de Ñuble", "nuble"]]) {
    assert.equal(epJob(toListed(epItem({ "Región": name }))!, "").region, key, name);
  }

  // Solo convocatorias con ficha en el portal: las de difusión llevan a otros sitios.
  assert.equal(toListed(epItem({ url: "https://postulaciones.carabineros.cl/", TipoTxt: "DIFUSION" })), null);
  assert.equal(toListed(epItem({ Cargo: " " })), null);
  assert.equal(sourceIdOf("https://www.empleospublicos.cl/pub/convocatorias/convpostularjefedpto.aspx?i=3562&c=4056&j=0&tipo=convpostularjefedpto"), "jefedpto-3562");
  assert.equal(sourceIdOf("https://www.empleospublicos.cl/pub/convocatorias/convFicha.aspx?i=145244&c=0&j=0&tipo=avisopizarronficha"), "145244");
  assert.equal(sourceIdOf("no es un link"), null);
  // El aviso de pizarrón está dentro de un iframe.
  assert.equal(fichaUrl("https://www.empleospublicos.cl/pub/convocatorias/convFicha.aspx?i=145244&c=0&j=0&tipo=avisopizarronficha"),
    "https://www.empleospublicos.cl/pub/convocatorias/avisopizarronficha.aspx?i=145244");

  assert.equal(jornadaOf("ADMINISTRATIVO(A) 44 HRS (3 VACANTES)"), "Jornada completa");
  assert.equal(jornadaOf("Médico Hematólogo 11 horas"), "Tiempo parcial (11 horas)");
  assert.equal(jornadaOf("Médico Anestesiólogo 22-33-44hrs."), null);
  assert.equal(jornadaOf("Profesional Ley 19.664, año 2026"), null);
  assert.deepEqual([epSalary("1545167,00"), epSalary("1,00"), epSalary(undefined)], [1545167, null, null]);

  // Cierra a la hora que dice, en la hora de Chile (las 12:00 del 30 de noviembre).
  const noon = new Date("2026-11-30T15:00:00Z");
  assert.equal(isClosed(toListed(epItem({ "Fecha Cierre Convocatoria": "30/11/2026 12:00:00" }))!, noon), true);
  assert.equal(isClosed(toListed(epItem({ "Fecha Cierre Convocatoria": "30/11/2026 16:00:00" }))!, noon), false);
  assert.equal(isClosed(toListed(epItem({ "Fecha Cierre Convocatoria": "" }))!, noon), false);
  assert.equal(decodeEntities("Ense&ntilde;anza, CAP&Iacute;TULO 2&ordm; &ldquo;Contrata&rdquo; &foo;"), "Enseñanza, CAPÍTULO 2º “Contrata” &foo;");
});

test("Empleos Públicos: recorre el listado entero, trae las fichas nuevas y dice cuáles siguen abiertas", async () => {
  const url = (i: number, tipo = "convpostularavisoTrabajo") =>
    `https://www.empleospublicos.cl/pub/convocatorias/${tipo === "avisopizarronficha" ? "convFicha" : tipo}.aspx?i=${i}&c=0&j=0&tipo=${tipo}`;
  const listing: Record<number, unknown> = {
    1: { total: 5, data: [epItem({ url: url(1) }), epItem({ url: url(2, "avisopizarronficha") }), epItem({ url: "https://postulaciones.carabineros.cl/", TipoTxt: "DIFUSION" })] },
    2: { total: 5, data: [epItem({ url: url(3), "Fecha Cierre Convocatoria": "20/11/2026 17:00:00" }), epItem({ url: url(4) })] },
  };
  const urls: string[] = [];
  const getJson = async (u: string) => (urls.push(u), listing[Number(new URL(u).searchParams.get("page"))]);
  const getHtml = async (u: string) => {
    urls.push(u);
    if (u.includes("i=4&")) throw new Error("503");
    return epFicha;
  };
  const opts = { getJson, getHtml, now: () => new Date("2026-11-30T15:00:00Z"), pause: async () => {} };
  const run = await empleospublicos(opts)({ maxPages: 3, isKnown: (id) => id === "empleospublicos:1" });
  // El 1 ya se conocía, el 3 cerró el 20, el de Carabineros no tiene ficha en el portal y la ficha del 4 no respondió.
  assert.deepEqual(run.jobs.map((j) => j.id), ["empleospublicos:2"]);
  assert.deepEqual([run.invalid, run.pages], [1, 2]);
  // Con el listado entero se sabe qué sigue abierto: el 3 no, aunque el listado lo traiga.
  assert.deepEqual(run.listed, ["empleospublicos:1", "empleospublicos:2", "empleospublicos:4"]);
  assert.equal(urls[0], "https://www.empleospublicos.cl/apiConvocatorias.ashx?page=1&pageSize=500&status=Abierta&sort=recent");
  assert.ok(urls.includes("https://www.empleospublicos.cl/pub/convocatorias/avisopizarronficha.aspx?i=2"));
  assert.equal(run.note, "3 abiertas con ficha en el portal, de 5");

  // Con tope, lo que falta queda para la próxima corrida.
  const capped = await empleospublicos({ ...opts, maxDetails: 1 })({ maxPages: 3, isKnown: () => false });
  assert.deepEqual(capped.jobs.map((j) => j.id), ["empleospublicos:1"]);
  assert.match(capped.note!, /tope de 1 fichas, 2 quedan para la próxima corrida/);
  // Sin recorrer todo, no se sabe qué se cerró.
  const partial = await empleospublicos(opts)({ maxPages: 1, isKnown: () => true });
  assert.equal(partial.listed, undefined);
  assert.match(partial.note!, /listado incompleto \(3 de 5\)/);
  // Un listado vacío es un cambio de la API: tomarlo como entero cerraría todo.
  await assert.rejects(empleospublicos({ ...opts, getJson: async () => ({ total: 0, data: [] }) })({ maxPages: 3, isKnown: () => false }), /no trae convocatorias/);
  assert.ok(sources(openDb(":memory:")).empleospublicos);
});

test("tres mensajes automáticos sin respuesta: al cuarto día avisa la pausa, y vuelve cuando responde", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56966665555";
  await tools.guardar_preferencias({ phone, resumen: "contador" });
  await addJob(db, { id: "a", title: "Contador a" });
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'a', 1, 'pending', ?)").run(phone, now());
  // La ventana de 24 h está cerrada: sale la plantilla y el aviso sigue pendiente.
  let nextId = 200;
  const sent: Array<{ text: string; template?: string; key: string }> = [];
  let optedOut = false;
  const send: Sender = async (m) => {
    if (optedOut) return { status: 403, code: "opted_out" };
    if (!m.template) return { status: 409, code: "outside_window" };
    sent.push({ text: m.text, template: m.template.name, key: m.key });
    return { status: 202, id: nextId++ };
  };
  const answered = new Set<number>();
  let vatioDown = false;
  const replied: Replied = async (id) => {
    if (vatioDown) throw new Error("Vatio 500");
    return answered.has(id);
  };
  // Las 9 de la mañana en Santiago del día `d` (desde el 23 de noviembre).
  const day = (d: number) => notifyAll(db, send, { at: new Date(Date.UTC(2026, 10, 22 + d, 12)), replied });
  const user = () => getUser(db, phone)!;
  const events = () => db.prepare("SELECT kind, reason FROM user_events WHERE phone = ? ORDER BY id").all(phone).map((e: any) => `${e.kind} ${e.reason}`);

  for (const d of [1, 2, 3]) assert.equal((await day(d)).template, 1);
  assert.equal(user().unanswered, 3);
  // Los mismos avisos siguen pendientes, pero cada día es otro mensaje para Vatio: con la misma clave daba un 409.
  assert.equal(new Set(sent.map((m) => m.key)).size, 3);
  // Al cuarto día, en vez de otro mensaje con avisos, el de la pausa, con su propia plantilla.
  const fourth = await day(4);
  assert.deepEqual([fourth.paused, fourth.template], [1, 0]);
  assert.deepEqual(sent.map((m) => m.template), ["nuevos_avisos_v2", "nuevos_avisos_v2", "nuevos_avisos_v2", "busqueda_en_pausa"]);
  assert.equal(sent.at(-1)!.text, PAUSE_TEXT);
  assert.deepEqual([user().active, user().paused_reason, user().last_message_id], [false, "sin_respuesta", 203]);
  // En pausa no se le escribe.
  const fifth = await day(5);
  assert.deepEqual([fifth.template, fifth.resumed, sent.length], [0, 0, 4]);
  // Responde al aviso de la pausa: vuelve, la cuenta parte de cero y le llega lo pendiente.
  answered.add(203);
  const sixth = await day(6);
  assert.deepEqual([sixth.resumed, sixth.template], [1, 1]);
  assert.deepEqual([user().active, user().paused_reason, user().unanswered], [true, null, 1]);
  assert.deepEqual(events(), ["pausa sin_respuesta", "reanuda sin_respuesta"]);

  // Si Vatio falla al leer la respuesta, no se pausa a nadie: sale el mensaje y la cuenta queda igual.
  db.prepare("UPDATE users SET unanswered = 3 WHERE phone = ?").run(phone);
  vatioDown = true;
  const seventh = await day(7);
  assert.deepEqual([seventh.paused, seventh.template, seventh.errors], [0, 1, ["Vatio 500"]]);
  assert.equal(user().unanswered, 3);
  // Responder cualquier mensaje reinicia la cuenta.
  vatioDown = false;
  answered.add(user().last_message_id!);
  await day(8);
  assert.equal(user().unanswered, 1);
  // Si al avisarle la pausa resulta que se dio de baja en WhatsApp, queda como baja.
  db.prepare("UPDATE users SET unanswered = 3 WHERE phone = ?").run(phone);
  optedOut = true;
  assert.equal((await day(9)).paused, 0);
  assert.deepEqual([user().active, user().paused_reason], [false, "baja"]);

  // Una pausa que pidió no se levanta sola, ni aunque responda o use una herramienta; una por no responder, sí.
  const asked = "+56966665556";
  const quiet = "+56966665557";
  await tools.guardar_preferencias({ phone: asked, resumen: "diseñador" });
  await tools.guardar_preferencias({ phone: quiet, resumen: "vendedor" });
  await tools.pausar_avisos({ phone: asked, pausar: true });
  db.prepare("UPDATE users SET last_message_id = 900 WHERE phone = ?").run(asked);
  answered.add(900);
  assert.equal((await day(10)).resumed, 0);
  assert.equal((await tools.ver_perfil({ phone: asked })).avisos_automaticos, "en pausa");
  pauseUser(db, quiet, "sin_respuesta");
  assert.equal((await tools.ver_perfil({ phone: quiet })).avisos_automaticos, "activos");

  // La consola muestra quién está en pausa y por qué, y las pausas y reanudaciones.
  const admin = createAdmin(db);
  const eng = admin.engagement(30);
  assert.equal(eng.active, 1);
  assert.deepEqual(eng.paused, { sin_respuesta: 0, pedido: 1, baja: 1, otro: 0 });
  assert.deepEqual(eng.period, { paused_no_reply: 2, resumed_after_no_reply: 2, paused_requested: 1, resumed_after_request: 0, opted_out: 1 });
  assert.deepEqual(eng.unanswered.map((r) => ({ ...r })), [{ streak: 0, users: 1 }]);
  const listed = admin.users(10).find((u) => u.id === phoneId(asked))!;
  assert.deepEqual([listed.active, listed.paused_reason], [false, "pedido"]);
  assert.deepEqual(admin.user(phoneId(phone))!.events.map((e) => e.kind), ["pausa", "reanuda", "pausa"]);
  // Al borrar sus datos se borran también sus pausas.
  await tools.borrar_mis_datos({ phone });
  assert.equal(events().length, 0);
});


test("analytics: cifras públicas por país, por día de publicación, sin duplicados ni el día en curso", async () => {
  const db = openDb(":memory:");
  const at = new Date("2026-11-30T15:00:00Z");
  const job = async (id: string, country: "CL" | "MX" | "PE" | "CO", seen: string, published: string | null, set = "") => {
    await addJob(db, { id, title: `Aviso ${id}`, country }, seen);
    db.prepare(`UPDATE jobs SET published_at = ? ${set} WHERE id = ?`).run(published, id);
  };
  await job("z", "CL", "2026-11-05T12:00:00Z", null); // desde aquí Chambeando lee el portal en Chile
  await job("a", "CL", "2026-11-25T12:00:00Z", "2026-11-20 10:00");
  await job("b", "CL", "2026-11-29T05:00:00Z", null); // sin fecha: el día en que apareció
  await job("c", "CL", "2026-11-28T12:00:00Z", "2026-12-05"); // fecha después de verlo: el día en que apareció
  await job("d", "CL", "2026-11-27T12:00:00Z", "2026-11-20", ", duplicate_of = 'a', embedding = NULL");
  await job("e", "MX", "2026-11-12T12:00:00Z", "2026-11-12T08:00:00.000Z", ", embedding = NULL"); // cerrado: cuenta el día, no sigue vigente
  await job("h", "MX", "2026-11-13T12:00:00Z", "2026-11-01"); // publicado antes de que se leyera el portal: no cuenta
  await job("f", "PE", "2026-11-30T09:00:00Z", "2026-11-30"); // hoy: todavía no
  await job("g", "CO", "2026-11-01T12:00:00Z", "2026-10-01"); // antes de la ventana
  const user = db.prepare("INSERT INTO users (phone, country, summary, active, matched_until, created_at, updated_at) VALUES (?, 'CL', 'x', ?, ?, ?, ?)");
  for (const [phone, active] of [["+56911111111", 1], ["+56922222222", 1], ["+56933333333", 0]] as const) user.run(phone, active, now(), now(), now());

  const s = publicStats(db, at);
  assert.equal(s.days.length, ANALYTICS_DAYS);
  assert.equal(s.days[0], "2026-10-31");
  assert.equal(s.days.at(-1), "2026-11-29");
  assert.equal(s.people, 2);
  assert.equal(s.open_jobs, 7); // z, a, b, c, h, f, g
  const by = Object.fromEntries(s.countries.map((c) => [c.country, c]));
  assert.deepEqual(Object.keys(by), ["CL", "MX", "PE", "CO"]);
  assert.equal(by.CL!.open_jobs, 4);
  assert.equal(by.MX!.open_jobs, 1);
  const day = (c: string, d: string) => by[c]!.new_jobs[s.days.indexOf(d)];
  const total = (c: string) => by[c]!.new_jobs.reduce<number>((a, b) => a + (b ?? 0), 0);
  assert.equal(day("CL", "2026-11-04"), null); // antes de leer el portal: sin dato, no cero
  assert.equal(day("CL", "2026-11-05"), 1);
  assert.equal(day("CL", "2026-11-06"), 0);
  assert.equal(day("CL", "2026-11-20"), 1);
  assert.equal(day("CL", "2026-11-29"), 1);
  assert.equal(day("CL", "2026-11-28"), 1);
  assert.equal(total("CL"), 4);
  assert.equal(day("MX", "2026-11-12"), 1);
  assert.equal(day("MX", "2026-11-01"), null);
  assert.equal(total("MX"), 1);
  assert.deepEqual(by.PE!.new_jobs, s.days.map(() => null)); // empezó hoy
  assert.equal(day("CO", "2026-10-31"), null);
  assert.equal(total("CO"), 0);
  // Sin clave, legibles desde otro sitio, y sin llenar el registro de llamadas.
  const server = createApp(db, fakeEmbed, "k", null, "").listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/analytics.json`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = await res.json();
    assert.equal(body.people, 2);
    assert.equal(body.open_jobs, 7);
    assert.equal(JSON.stringify(body).includes("+569"), false);
  } finally {
    server.close();
  }
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM api_log WHERE path LIKE '/analytics%'").get() as { n: number }).n, 0);
});

test("analytics: por portal, los vigentes, los nuevos al día, cuántos dicen el sueldo o no piden experiencia y cuántos estaban cerrados al revisar", async () => {
  const db = openDb(":memory:");
  const at = new Date("2026-11-30T15:00:00Z");
  type Opts = { country?: "CL" | "MX" | "AR"; seen?: string; salary?: number; facts?: object | string; checked?: string; closed?: boolean; unknown?: boolean };
  const job = async (id: string, source: string, o: Opts = {}) => {
    await addJob(db, { id, title: `Aviso ${id}`, country: o.country ?? "CL" }, o.seen ?? "2026-11-25T12:00:00Z");
    const facts = o.facts === undefined ? null : typeof o.facts === "string" ? o.facts : JSON.stringify(o.facts);
    const answer = !o.checked || o.unknown ? null : o.closed ? 0 : 1;
    db.prepare("UPDATE jobs SET source = ?, salary = ?, facts = ?, checked_at = ?, checked_open = ? WHERE id = ?").run(source, o.salary ?? null, facts, o.checked ?? null, answer, id);
    if (o.closed) db.prepare("UPDATE jobs SET embedding = NULL WHERE id = ?").run(id);
  };
  // Trabajando, leído desde el 25: 40 avisos ese día, 5 días contados de los últimos 7.
  for (let i = 0; i < 40; i++) {
    await job(`t${i}`, "trabajando", {
      salary: i < 10 ? 500_000 : undefined, // 10 con sueldo del portal
      // 20 leídos por el modelo: 5 sin experiencia, y 5 con un sueldo que solo dice la descripción
      facts: i >= 10 && i < 30 ? { experience: i < 15 ? 0 : 2, salary: i < 15 ? 600_000 : null } : i === 30 ? "{roto" : undefined,
      checked: i < 20 || (i >= 35 && i < 38) || i === 39 ? "2026-11-29T10:00:00Z" : i === 38 ? "2026-11-01T10:00:00Z" : undefined,
      // 3 cerrados de 23 revisados en la semana. No cuentan el revisado hace un mes ni uno del que el portal no respondió claro.
      closed: i >= 35 && i < 38,
      unknown: i === 39,
    });
  }
  for (const id of ["g1", "g2", "g3"]) await job(id, "getonboard", { seen: "2026-11-10T12:00:00Z" });
  await job("b1", "bne");
  await job("c1", "computrabajo", { country: "MX", seen: "2026-11-30T09:00:00Z" }); // empezó hoy
  await job("a1", "bumeran", { country: "AR" }); // un país donde Chamba no está

  const s = publicStats(db, at);
  assert.deepEqual(s.portals.map((p) => `${p.name} ${p.country}`), ["Trabajando CL", "Get on Board CL", "Bolsa Nacional de Empleo CL", "Computrabajo MX"]);
  const [t, g, , c] = s.portals;
  assert.deepEqual({ ...t }, {
    source: "trabajando", name: "Trabajando", country: "CL", open_jobs: 37, new_per_day: 8,
    with_salary: 15 / 37, no_experience: 5 / 20, checked: 23, closed: 3 / 23,
  });
  // Pocos avisos: sin proporciones. Get on Board se lee entero y no se le pregunta.
  assert.deepEqual([g!.open_jobs, g!.new_per_day, g!.with_salary, g!.no_experience, g!.checked, g!.closed], [3, 0, null, null, 0, null]);
  assert.equal(c!.new_per_day, null);
});

test("app: entra con el link de Chamba, ve sus avisos, opina, y borrar cierra la sesión", async () => {
  const { generateKeyPairSync, verify } = await import("node:crypto");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const db = openDb(":memory:");
  const identityKey = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const server = createApp(db, fakeEmbed, "k", null, "", {}, { identityKey, demo: { phone: "", code: "" } }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, body?: unknown, session?: string) =>
    fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(session ? { authorization: `Bearer ${session}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    const phone = "+56911223344";
    // Sin sesión no se ve nada.
    assert.equal((await call("/app/yo")).status, 401);
    const { link } = await createTools(db, fakeEmbed, null).link_app({ phone });
    const ok = await call("/app/canjear", { token: link });
    assert.equal(ok.status, 200);
    const me = await ok.json();
    assert.equal(me.telefono, phone);
    assert.equal(me.pais, "Chile");
    assert.equal(me.perfil, null); // todavía no le contó a Chamba qué busca
    // El token del chat: firmado, para el workspace, con su número y sin el número a la vista en `sub`.
    const [head, claims, sig] = me.chat.token.split(".");
    assert.ok(verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(sig, "base64url")));
    const payload = JSON.parse(Buffer.from(claims, "base64url").toString());
    assert.equal(payload.aud, config.vatio.workspace);
    assert.equal(payload.phone_number, phone);
    assert.equal(payload.sub, phoneId(phone));
    assert.ok(payload.exp > Date.now() / 1000);
    // El link sirve una vez.
    assert.equal((await call("/app/canjear", { token: link })).status, 410);

    const session = me.sesion as string;
    assert.equal(db.prepare("SELECT 1 FROM app_sessions WHERE token_hash = ?").get(session), undefined);
    // Pausar antes de tener perfil no tiene sentido.
    assert.equal((await call("/app/pausa", { pausar: true }, session)).status, 409);

    // Le cuenta a Chamba qué busca (por el chat, con su número del token) y le llegan avisos.
    await addJob(db, { id: "a", title: "Contador general" });
    await createTools(db, fakeEmbed, null).guardar_preferencias({ phone, resumen: "contador" });
    await addJob(db, { id: "b", title: "Contador de costos" });
    db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'b', 1, 'pending', ?) ON CONFLICT DO NOTHING").run(phone, now());
    // "a" se lo mostró Chamba en el chat y "b" espera: los dos son nuevos en el historial hasta que lo abre.
    assert.equal((await (await call("/app/yo", undefined, session)).json()).avisos_nuevos, 2);
    const list = await (await call("/app/avisos", undefined, session)).json();
    assert.deepEqual(list.avisos.map((a: any) => a.id).sort(), ["a", "b"]);
    assert.equal(list.avisos.every((a: any) => a.nuevo), true);
    // Ya los vio, y el pendiente cuenta como entregado: la próxima vez no son nuevos.
    const again = await (await call("/app/avisos", undefined, session)).json();
    assert.equal(again.avisos.every((a: any) => !a.nuevo), true);
    assert.equal((await (await call("/app/yo", undefined, session)).json()).avisos_nuevos, 0);

    // Opina con su sesión: el teléfono del cuerpo no cuenta.
    assert.equal((await call("/app/opinion", { aviso_id: "a", util: true, phone: "+56900000000" }, session)).status, 200);
    assert.equal((db.prepare("SELECT useful FROM deliveries WHERE phone = ? AND job_id = 'a'").get(phone) as { useful: number }).useful, 1);
    assert.equal((await (await call("/app/avisos", undefined, session)).json()).avisos.find((a: any) => a.id === "a").util, true);

    // El link de un aviso que le llegó al chat se abre en la app y lo marca visto; el de otra persona, no.
    await addJob(db, { id: "c", title: "Contador auditor" });
    markSent(db, phone, ["c"]);
    assert.equal((await (await call("/app/yo", undefined, session)).json()).avisos_nuevos, 1);
    const one = await (await call(`/app/avisos/${linkToken(phone, "c")}`, undefined, session)).json();
    assert.equal(one.id, "c");
    assert.equal(one.cargo, "Contador auditor");
    assert.equal(one.nuevo, true);
    assert.equal(typeof one.descripcion, "string");
    assert.equal((await (await call("/app/yo", undefined, session)).json()).avisos_nuevos, 0);
    assert.equal((await call(`/app/avisos/${linkToken("+56900000000", "c")}`, undefined, session)).status, 404);
    assert.equal((await call(`/app/avisos/${linkToken(phone, "c")}`)).status, 401);
    assert.deepEqual(await (await call("/app/pausa", { pausar: true }, session)).json(), { activo: false });
    assert.equal((await (await call("/app/yo", undefined, session)).json()).avisos_activos, false);

    // Compartir Chamba: el link lleva su ref (no su número), y cada vez queda anotada para la consola.
    const ref = (await (await call("/app/yo", undefined, session)).json()).ref;
    assert.match(ref, /^[0-9a-f]{8}$/);
    assert.equal((await call("/app/compartir", { resultado: "enviada", app: "net.whatsapp.WhatsApp.ShareExtension" }, session)).status, 200);
    assert.equal((await call("/app/compartir", { resultado: "cancelada" }, session)).status, 200);
    assert.equal((await call("/app/compartir", { resultado: "otra" }, session)).status, 422);
    const shares = createAdmin(db).shares(7);
    assert.deepEqual({ taps: shares.taps, sent: shares.sent, people: shares.people }, { taps: 2, sent: 1, people: 1 });
    assert.deepEqual(shares.by_app.map((r) => ({ ...r })), [{ app: "net.whatsapp.WhatsApp.ShareExtension", sent: 1 }]);

    // El token de push queda en la sesión; si otra sesión entra en el mismo equipo, pasa a esa.
    assert.equal((await call("/app/push", { token: "token-del-equipo-1", plataforma: "ios" }, session)).status, 200);
    assert.equal((db.prepare("SELECT push_token FROM app_sessions").get() as { push_token: string }).push_token, "token-del-equipo-1");

    // Borrar sus datos borra también la sesión.
    assert.deepEqual(await (await call("/app/borrar", {}, session)).json(), { borrado: true });
    assert.equal(getUser(db, phone), null);
    assert.equal((await call("/app/yo", undefined, session)).status, 401);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM app_sessions").get() as { n: number }).n, 0);
  } finally {
    server.close();
  }
});

test("avisos en el chat de la app (con una notificación) a quien la tiene; sin la app, WhatsApp, o nada si WhatsApp está apagado", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const withApp = "+56911110000";
  const without = "+56922220000";
  for (const phone of [withApp, without]) await tools.guardar_preferencias({ phone, resumen: "contador" });
  for (const id of ["a", "b", "c", "d"]) {
    await addJob(db, { id, title: `Contador ${id}` });
    for (const phone of [withApp, without]) {
      db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, ?, 1, 'pending', ?) ON CONFLICT DO NOTHING").run(phone, id, now());
    }
  }
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at, push_token, platform) VALUES ('h1', ?, ?, ?, 'tok-ok', 'android')").run(withApp, now(), now());
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at, push_token, platform) VALUES ('h2', ?, ?, ?, 'tok-viejo', 'ios')").run(withApp, now(), now());
  const pushed: Array<{ token: string; titulo: string; texto: string; datos: Record<string, string> }> = [];
  const push = async (d: { token: string }, m: { titulo: string; texto: string; datos: Record<string, string> }) =>
    d.token === "tok-viejo" ? ("invalid" as const) : (pushed.push({ token: d.token, ...m }), "ok" as const);
  const msgs: Array<{ to: string; channel?: string; user?: string; text: string }> = [];
  const send: Sender = async (m) => (msgs.push({ to: m.to, channel: m.channel, user: m.user, text: m.text }), { status: 202, mode: "text", id: 1 });
  const at = new Date("2026-11-23T15:00:00Z"); // 12:00 en Santiago

  const r = await notifyAll(db, send, { at, push, whatsapp: true, replied: async () => false });
  assert.equal(r.app, 1);
  assert.equal(r.sent, 1);
  const inApp = msgs.filter((m) => m.channel === "app");
  assert.deepEqual(inApp.map((m) => m.to), [withApp]);
  assert.deepEqual(inApp.map((m) => m.user), [phoneId(withApp)]);
  assert.match(inApp[0]!.text, /^Encontré 3 avisos nuevos para ti:\n\n1\. \*Contador/);
  assert.match(inApp[0]!.text, /Tengo 1 aviso más para ti/);
  assert.deepEqual(msgs.filter((m) => !m.channel).map((m) => m.to), [without]);
  assert.deepEqual(pushed.map((p) => p.token), ["tok-ok"]);
  assert.equal(pushed[0]!.titulo, "Encontré 3 avisos nuevos para ti");
  assert.match(pushed[0]!.texto, /^Contador [a-d] y 2 más$/);
  assert.deepEqual(pushed[0]!.datos, { pantalla: "avisos" });
  const sent = (phone: string) => (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'sent'").get(phone) as { n: number }).n;
  assert.equal(sent(withApp), 3); // tres por mensaje, como por WhatsApp
  assert.equal(sent(without), 3);
  // El token que ya no sirve se olvida.
  assert.equal(db.prepare("SELECT 1 FROM app_sessions WHERE push_token = 'tok-viejo'").get(), undefined);
  // En la app no se cuentan mensajes sin respuesta.
  assert.equal(getUser(db, withApp)!.unanswered, 0);

  // Con WhatsApp apagado, el que no tiene la app espera; el de la app, uno al día.
  await addJob(db, { id: "e", title: "Contador e" });
  for (const phone of [withApp, without]) {
    db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'e', 1, 'pending', ?)").run(phone, now());
  }
  const later = await notifyAll(db, send, { at: new Date("2026-11-23T16:00:00Z"), push, whatsapp: false, replied: async () => false });
  assert.equal(later.held, 1);
  assert.equal(later.waiting, 1);
  assert.equal(later.app + later.push + later.sent + later.template, 0);
  const tomorrow = await notifyAll(db, send, { at: new Date("2026-11-24T15:00:00Z"), push, whatsapp: false, replied: async () => false });
  assert.equal(tomorrow.app, 1);
  assert.equal(pushed.at(-1)!.titulo, "Encontré 2 avisos nuevos para ti");
  assert.match(pushed.at(-1)!.texto, /^Contador [a-e] y 1 más$/);

  // Sin una conversación en la app (entró y todavía no escribe), solo la notificación con todos, que abre los avisos.
  await addJob(db, { id: "f", title: "Contador f" });
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'f', 1, 'pending', ?)").run(withApp, now());
  const noChat: Sender = async (m) =>
    m.channel === "app" ? { status: 404, code: NO_APP_CHAT, message: "no app conversation" } : { status: 202, mode: "text", id: 1 };
  const fallback = await notifyAll(db, noChat, { at: new Date("2026-11-25T15:00:00Z"), push, whatsapp: false, replied: async () => false });
  assert.equal(fallback.push, 1);
  assert.equal(pushed.at(-1)!.titulo, "Encontré un aviso nuevo para ti");
  assert.deepEqual(pushed.at(-1)!.datos, { pantalla: "avisos" });
  assert.equal(sent(withApp), 6);

  // Si se dio de baja en el chat de la app, su búsqueda queda en pausa, como por WhatsApp.
  await addJob(db, { id: "g", title: "Contador g" });
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'g', 1, 'pending', ?)").run(withApp, now());
  const optedOut: Sender = async () => ({ status: 403, code: "opted_out", message: "opted out" });
  const out = await notifyAll(db, optedOut, { at: new Date("2026-11-26T15:00:00Z"), push, whatsapp: false, replied: async () => false });
  assert.equal(out.failed, 1);
  assert.equal(out.errors.length, 0);
  assert.equal(getUser(db, withApp)!.active, false);
  assert.equal(sent(withApp), 6);
});

test("app: entra con el link de un solo uso que Chamba manda por WhatsApp", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const db = openDb(":memory:");
  const identityKey = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const server = createApp(db, fakeEmbed, "k", null, "", {}, { identityKey, demo: { phone: "+56900000001", code: "424242" } }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    const phone = "+56911223344";
    // La herramienta de Chamba (con la clave del backend) da el link; la app lo canjea, pegado entero o solo el token.
    const made = await post("/tools/link_app", { phone: "+56 9 1122 3344" }, { authorization: "Bearer k" });
    assert.equal(made.status, 200);
    const { link, vence } = await made.json();
    assert.match(link, /^https:\/\/holachamba\.com\/a\/[\w-]{24}$/);
    assert.ok(Date.parse(vence) > Date.now() + 6 * 86_400_000);
    assert.equal(db.prepare("SELECT 1 FROM app_links WHERE token_hash = ?").get(link.split("/a/")[1]), undefined); // guarda el hash
    const ok = await post("/app/canjear", { token: ` ${link} ` });
    assert.equal(ok.status, 200);
    const me = await ok.json();
    assert.equal(me.telefono, phone);
    assert.equal(typeof me.sesion, "string");
    assert.equal(me.chat.workspace, config.vatio.workspace);
    const yo = await fetch(`${base}/app/yo`, { headers: { authorization: `Bearer ${me.sesion}` } });
    assert.equal((await yo.json()).telefono, phone);
    // Sirve una vez.
    const again = await post("/app/canjear", { token: link.split("/a/")[1] });
    assert.equal(again.status, 410);
    assert.match((await again.json()).error, /Pídele uno nuevo a Chamba/);
    // Uno vencido o inventado, tampoco.
    const old = await post("/tools/link_app", { phone }, { authorization: "Bearer k" }).then((r) => r.json());
    db.prepare("UPDATE app_links SET expires_at = ? WHERE used_at IS NULL").run(new Date(Date.now() - 1000).toISOString());
    assert.equal((await post("/app/canjear", { token: old.link })).status, 410);
    assert.equal((await post("/app/canjear", { token: "inventado-123456789012" })).status, 410);
    // Sin la clave del backend, nadie saca un link para otro número.
    assert.equal((await post("/tools/link_app", { phone })).status, 401);
    // El código fijo de la revisión de las tiendas entra como la cuenta de revisión.
    const review = await post("/app/canjear", { token: "https://holachamba.com/a/424242" });
    assert.equal((await review.json()).telefono, "+56900000001");
    // Borrar los datos borra también sus links.
    await post("/tools/link_app", { phone }, { authorization: "Bearer k" });
    await post("/tools/borrar_mis_datos", { phone }, { authorization: "Bearer k" });
    assert.equal(db.prepare("SELECT 1 FROM app_links WHERE phone = ?").get(phone), undefined);
  } finally {
    server.close();
  }
});

test("app: quien entra con el link de WhatsApp encuentra a Chamba esperándolo con su búsqueda y sus avisos en el chat", async () => {
  const db = openDb(":memory:");
  const msgs: Array<Parameters<Sender>[0]> = [];
  let reply = { status: 202, mode: "text", id: 1 } as Awaited<ReturnType<Sender>>;
  const send: Sender = async (m) => (msgs.push(m), reply);
  const server = createApp(db, fakeEmbed, "k", null, "", {}, { identityKey: "", demo: { phone: "+56900000001", code: "424242" }, send }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer k" }, body: JSON.stringify(body) });
  const status = (phone: string) => db.prepare("SELECT job_id, status FROM deliveries WHERE phone = ? ORDER BY job_id").all(phone).map((r: any) => `${r.job_id}:${r.status}`);
  try {
    const phone = "+56911223344";
    await post("/tools/guardar_preferencias", { phone, resumen: "contador" });
    for (const id of ["a", "b", "c", "d"]) {
      await addJob(db, { id, title: `Contador ${id}` });
      db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, ?, 1, 'pending', ?)").run(phone, id, now());
    }
    const { link } = await post("/tools/link_app", { phone }).then((r) => r.json());
    assert.equal((await post("/app/canjear", { token: link })).status, 200);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]!.channel, "app");
    assert.equal(msgs[0]!.user, phoneId(phone));
    assert.ok(msgs[0]!.text.startsWith(`${WELCOME_TEXT}\n\nEncontré 3 avisos nuevos para ti:`));
    assert.match(msgs[0]!.text, /Tengo 1 aviso más para ti/);
    assert.deepEqual(status(phone).filter((s) => s.endsWith(":sent")).length, 3);
    assert.ok(getUser(db, phone)!.last_notified_at);

    const other = "+56922334455";
    await post("/tools/guardar_preferencias", { phone: other, resumen: "garzón" });
    const second = await post("/tools/link_app", { phone: other }).then((r) => r.json());
    await post("/app/canjear", { token: second.link });
    assert.equal(msgs[1]!.text, `${WELCOME_TEXT}\n\n${WELCOME_NO_JOBS}`);
    assert.equal(getUser(db, other)!.last_notified_at, null);

    await post("/app/canjear", { token: "424242" });
    assert.equal(msgs.length, 2);

    reply = { status: 500, code: "internal", message: "caído" };
    await addJob(db, { id: "e", title: "Garzón e" });
    db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'e', 1, 'pending', ?)").run(other, now());
    const third = await post("/tools/link_app", { phone: other }).then((r) => r.json());
    const entered = await post("/app/canjear", { token: third.link });
    assert.equal(entered.status, 200);
    assert.ok(status(other).includes("e:pending"));
  } finally {
    server.close();
  }
});

test("app: alguien nuevo empieza sin escribir nada, con el país de su teléfono, y Chamba lo reconoce por su clave", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const db = openDb(":memory:");
  const identityKey = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const server = createApp(db, fakeEmbed, "k", null, "", {}, { identityKey }).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
  try {
    // Empieza sin número: su clave lleva el país que dice su teléfono, y el chat lo conoce por ella, sin phone_number.
    const me = await post("/app/empezar", { pais: "PE" }).then((r) => r.json());
    assert.equal(me.telefono, null);
    assert.equal(me.pais, "Perú");
    assert.equal(me.perfil, null);
    const claims = claimsOf(me.chat.token);
    assert.match(claims.sub, /^app_pe_[0-9a-f]{20}$/);
    assert.equal(claims.phone_number, undefined);
    const key = claims.sub as string;
    // Vatio manda su clave a las herramientas ($auth.subject) y su búsqueda queda en Perú.
    const saved = await post("/tools/guardar_preferencias", { phone: key, resumen: "cajero en Lima" }, { authorization: "Bearer k" });
    assert.equal(saved.status, 200);
    assert.equal(getUser(db, key)!.country, "PE");
    const yo = await fetch(`${base}/app/yo`, { headers: { authorization: `Bearer ${me.sesion}` } }).then((r) => r.json());
    assert.equal(yo.perfil.resumen, "cajero en Lima");
    // Ya está en la app: no hay link que mandarle.
    assert.equal((await post("/tools/link_app", { phone: key }, { authorization: "Bearer k" })).status, 409);

    // Un teléfono de otro país: Chamba le pregunta dónde busca.
    const us = await post("/app/empezar", { pais: "US" }).then((r) => r.json());
    assert.equal(us.pais, null);
    const usKey = claimsOf(us.chat.token).sub as string;
    assert.match(usKey, /^app_xx_/);
    const asks = await post("/tools/guardar_preferencias", { phone: usKey, resumen: "garzón" }, { authorization: "Bearer k" });
    assert.equal(asks.status, 422);
    assert.match((await asks.json()).error, /No sé en qué país busca/);
    assert.equal((await post("/tools/guardar_preferencias", { phone: usKey, resumen: "garzón", pais: "Chile" }, { authorization: "Bearer k" })).status, 200);
    // Sin número no hay cómo volver a entrar: salir borra todo.
    const out = await post("/app/salir", {}, { authorization: `Bearer ${us.sesion}` }).then((r) => r.json());
    assert.equal(out.borrado, true);
    assert.equal(getUser(db, usKey), null);
    assert.equal(db.prepare("SELECT 1 FROM app_sessions WHERE phone = ?").get(usKey), undefined);

    // Quien empezó sin número y después toca su link de WhatsApp entra a su búsqueda de siempre, y lo de antes se borra.
    const phone = "+56911223344";
    await post("/tools/guardar_preferencias", { phone, resumen: "contador" }, { authorization: "Bearer k" });
    const { link } = await post("/tools/link_app", { phone }, { authorization: "Bearer k" }).then((r) => r.json());
    const moved = await post("/app/canjear", { token: link }, { authorization: `Bearer ${me.sesion}` }).then((r) => r.json());
    assert.equal(moved.telefono, phone);
    assert.equal(moved.perfil.resumen, "contador");
    assert.equal(getUser(db, key), null);
    assert.equal(db.prepare("SELECT 1 FROM app_sessions WHERE phone = ?").get(key), undefined);
    assert.equal(db.prepare("SELECT 1 FROM user_events WHERE phone = ?").get(key), undefined);

    // Empezar no pide nada, así que se acota por IP: 10 por hora.
    for (let i = 2; i < 10; i++) assert.equal((await post("/app/empezar", {})).status, 200);
    assert.equal((await post("/app/empezar", {})).status, 429);
  } finally {
    server.close();
  }
});

test("avisos a quien empezó en la app sin número: en su chat, por su clave y con su token del chat; sin sesión, esperan", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const identityKey = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const key = "app_cl_0123456789abcdef0123";
  await tools.guardar_preferencias({ phone: key, resumen: "contador" });
  for (const id of ["a", "b"]) {
    await addJob(db, { id, title: `Contador ${id}` });
    db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, ?, 1, 'pending', ?)").run(key, id, now());
  }
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at) VALUES ('h', ?, ?, ?)").run(key, now(), now());
  const msgs: Array<Parameters<Sender>[0]> = [];
  const send: Sender = async (m) => (msgs.push(m), { status: 202, mode: "text", id: 1 });
  const at = new Date("2026-11-23T15:00:00Z");

  const r = await notifyAll(db, send, { at, push: null, identityKey, replied: async () => false });
  assert.equal(r.app, 1);
  assert.equal(msgs[0]!.channel, "app");
  assert.equal(msgs[0]!.user, key);
  const claims = JSON.parse(Buffer.from(msgs[0]!.identity!.split(".")[1]!, "base64url").toString());
  assert.equal(claims.sub, key);
  assert.equal(claims.phone_number, undefined);

  await addJob(db, { id: "c", title: "Contador c" });
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'c', 1, 'pending', ?)").run(key, now());
  const unsigned = await notifyAll(db, send, { at: new Date("2026-11-24T15:00:00Z"), push: null, identityKey: "", replied: async () => false });
  assert.equal(unsigned.app, 1);
  assert.equal(msgs[1]!.user, key);
  assert.equal(msgs[1]!.identity, undefined);

  await addJob(db, { id: "d", title: "Contador d" });
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'd', 1, 'pending', ?)").run(key, now());
  db.prepare("DELETE FROM app_sessions WHERE phone = ?").run(key);
  const gone = await notifyAll(db, send, { at: new Date("2026-11-25T15:00:00Z"), push: null, identityKey, whatsapp: true, replied: async () => false });
  assert.equal(gone.held, 1);
  assert.equal(msgs.length, 2);
});

test("con las apps en las tiendas, a quien no tiene la app Chamba le manda el link para entrar en vez de avisos, dos veces", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56933330000";
  await tools.guardar_preferencias({ phone, resumen: "contador" });
  const addPending = async (ids: string[]) => {
    for (const id of ids) {
      await addJob(db, { id, title: `Contador ${id}` });
      db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, ?, 1, 'pending', ?)").run(phone, id, now());
    }
  };
  await addPending(["a", "b", "c"]);
  const msgs: Array<Parameters<Sender>[0]> = [];
  let window = false;
  const send: Sender = async (m) => {
    msgs.push(m);
    return !window && !m.template ? { status: 422, code: "outside_window" } : { status: 202, mode: m.template ? "template" : "text", id: msgs.length };
  };
  const run = (day: string) => notifyAll(db, send, { at: new Date(`${day}T15:00:00Z`), push: null, invites: true, whatsapp: false, replied: async () => false });

  // Ventana cerrada: la plantilla, con cuántos avisos tiene y el link (un solo uso) en el botón. Los avisos esperan.
  const first = await run("2026-11-23");
  assert.equal(first.invited, 1);
  const template = msgs.at(-1)!.template!;
  assert.equal(template.name, config.vatio.inviteTemplate);
  assert.deepEqual(template.params, ["3 avisos nuevos"]);
  const token = template.buttons![0]!.params[0]!;
  assert.equal(template.buttons![0]!.index, 0);
  assert.match(token, /^[\w-]{24}$/);
  assert.equal(redeemAppLink(db, token, Date.parse("2026-11-23T16:00:00Z")), phone);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(phone) as { n: number }).n, 3);

  // Al otro día, aunque haya avisos nuevos, no se insiste.
  await addPending(["d"]);
  assert.equal((await run("2026-11-24")).held, 1);
  // A la semana, otra vez, ahora con la ventana abierta: como texto, con el link a la vista.
  window = true;
  const again = await run("2026-11-30");
  assert.equal(again.invited, 1);
  assert.match(msgs.at(-1)!.text, /^¡Encontré 4 avisos nuevos para ti! 🙌 Te los dejé en la app de Chamba/);
  assert.match(msgs.at(-1)!.text, /\n\nhttps:\/\/holachamba\.com\/a\/[\w-]{24}\n\nSirve una vez y por una semana\.$/);
  assert.equal(msgs.at(-1)!.template, undefined);
  // Después, sus avisos lo esperan en la app.
  const sent = msgs.length;
  assert.equal((await run("2026-12-08")).held, 1);
  assert.equal(msgs.length, sent);
  assert.equal(getUser(db, phone)!.unanswered, 0);
});

test("solo en la app: por WhatsApp las herramientas responden con el link para entrar, salvo borrar los datos", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56944440000";
  await tools.guardar_preferencias({ phone, resumen: "garzón" });
  // Apagado, desde la app o sin canal, la herramienta sigue de largo.
  assert.equal(appOnlyReply(db, "buscar_avisos", { phone, canal: "whatsapp" }, false), null);
  assert.equal(appOnlyReply(db, "buscar_avisos", { phone, canal: "ios" }, true), null);
  assert.equal(appOnlyReply(db, "buscar_avisos", { phone }, true), null);
  // Borrar los datos y anotar lo que cuenta de un aviso siguen funcionando por WhatsApp.
  assert.equal(appOnlyReply(db, "borrar_mis_datos", { phone, canal: "whatsapp" }, true), null);
  assert.equal(appOnlyReply(db, "registrar_opinion", { phone, canal: "whatsapp", aviso_id: "x", util: true }, true), null);
  // Por WhatsApp: un link de un solo uso para entrar como esa persona.
  const reply = appOnlyReply(db, "ver_perfil", { phone, canal: "whatsapp" }, true)!;
  assert.equal(reply.solo_app, true);
  assert.match(reply.link, /^https:\/\/holachamba\.com\/a\/[\w-]{24}$/);
  assert.equal(redeemAppLink(db, reply.link.slice(-24)), phone);
  // También a alguien nuevo: entra y empieza en la app. No se guarda nada por WhatsApp.
  const nuevo = appOnlyReply(db, "guardar_preferencias", { phone: "+56955550000", canal: "whatsapp", resumen: "cajero" }, true)!;
  assert.equal(redeemAppLink(db, nuevo.link.slice(-24)), "+56955550000");
  assert.equal(getUser(db, "+56955550000"), null);
});

test("WhatsApp cerrado a gente nueva: quien tiene su búsqueda por WhatsApp sigue ahí; alguien nuevo o que ya tiene la app, a la app", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const [conBusqueda, conApp, nuevo] = ["+56933330001", "+56933330002", "+56933330003"];
  await tools.guardar_preferencias({ phone: conBusqueda, resumen: "garzón" });
  await tools.guardar_preferencias({ phone: conApp, resumen: "cajera" });
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at) VALUES ('h', ?, ?, ?)").run(conApp, now(), now());
  // Quien ya tenía su búsqueda por WhatsApp sigue igual, y puede pedir el link de la app.
  assert.equal(appOnlyReply(db, "buscar_avisos", { phone: conBusqueda, canal: "whatsapp" }, false, true), null);
  assert.equal(appOnlyReply(db, "link_app", { phone: conBusqueda, canal: "whatsapp" }, false, true), null);
  // Alguien nuevo no guarda nada por WhatsApp: recibe el link para entrar a la app con su número.
  const reply = appOnlyReply(db, "ver_perfil", { phone: nuevo, canal: "whatsapp" }, false, true)!;
  assert.equal(reply.solo_app, true);
  assert.equal(redeemAppLink(db, reply.link.slice(-24)), nuevo);
  assert.ok(appOnlyReply(db, "guardar_preferencias", { phone: nuevo, canal: "whatsapp", resumen: "cajero" }, false, true));
  // Quien ya entró a la app sigue ahí, no por WhatsApp.
  assert.ok(appOnlyReply(db, "buscar_avisos", { phone: conApp, canal: "whatsapp" }, false, true));
  // Desde la app, nada cambia; borrar los datos sigue funcionando por WhatsApp.
  assert.equal(appOnlyReply(db, "guardar_preferencias", { phone: nuevo, canal: "android" }, false, true), null);
  assert.equal(appOnlyReply(db, "borrar_mis_datos", { phone: nuevo, canal: "whatsapp" }, false, true), null);
});

test("cuando alguien le pide a Chamba que postule por él, se anota para contarlo, y se borra con sus datos", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const [a, b] = ["+56955550001", "+56955550002"];
  assert.deepEqual(await tools.pide_postular({ phone: a, pedido: "¿puedes postular por mí al de cajero?" }), { anotado: true });
  await tools.pide_postular({ phone: a, pedido: null });
  await tools.pide_postular({ phone: b });
  const s = stats(db, 7).apply_requests;
  assert.deepEqual([s.requests, s.people], [3, 2]);
  assert.equal(s.recent.at(-1)!.pedido, "¿puedes postular por mí al de cajero?");
  await tools.borrar_mis_datos({ phone: a });
  assert.deepEqual([stats(db, 7).apply_requests.requests, stats(db, 7).apply_requests.people], [1, 1]);
});

test("con WhatsApp en pausa no sale nada por WhatsApp: ni avisos, ni invitaciones, ni la pausa, ni la lista de espera", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const [wa, quiet, closing, inApp] = ["+56944440001", "+56944440002", "+51944440003", "+56944440004"];
  for (const phone of [wa, quiet, closing, inApp]) await tools.guardar_preferencias({ phone, resumen: "contador" });
  await addJob(db, { id: "p1", title: "Contador" });
  for (const phone of [wa, quiet, inApp]) {
    db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'p1', 1, 'pending', ?)").run(phone, now());
  }
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at) VALUES ('h', ?, ?, ?)").run(inApp, now(), now());
  // Uno con tres mensajes sin responder, que sin la pausa recibiría el aviso de la pausa.
  db.prepare("UPDATE users SET unanswered = ?, last_message_id = 9 WHERE phone = ?").run(config.maxUnanswered, quiet);
  db.prepare("UPDATE users SET country = 'AR' WHERE phone = ?").run(closing);
  const msgs: Array<Parameters<Sender>[0]> = [];
  const send: Sender = async (m) => (msgs.push(m), { status: 202, id: msgs.length });
  const at = new Date("2026-12-07T15:00:00Z");

  const countries = await syncCountries(db, send, { at, whatsapp: false });
  assert.equal(countries.paused, 1);
  assert.deepEqual([getUser(db, closing)!.active, getUser(db, closing)!.paused_reason], [false, "pais"]);
  const out = await notifyAll(db, send, { at, push: null, whatsapp: false, invites: false, replied: async () => false });
  assert.deepEqual([out.held, out.app, out.paused], [2, 1, 0]);
  // Solo le escribe a quien tiene la app, en su chat; los demás conservan sus avisos para cuando entren.
  assert.deepEqual(msgs.map((m) => [m.to, m.channel]), [[inApp, "app"]]);
  assert.equal(getUser(db, quiet)!.active, true);
  const pending = (phone: string) => (db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE phone = ? AND status = 'pending'").get(phone) as { n: number }).n;
  assert.deepEqual([wa, quiet].map(pending), [1, 1]);
  // Por WhatsApp, a quien ya buscaba ahí, cada herramienta responde el traspaso a la app; borrar sus datos sigue.
  assert.equal(appOnlyReply(db, "buscar_avisos", { phone: wa, canal: "whatsapp" }, true, true)!.solo_app, true);
  assert.equal(appOnlyReply(db, "borrar_mis_datos", { phone: wa, canal: "whatsapp" }, true, true), null);
  // Y la mudanza, que manda una plantilla a todos, no corre.
  await assert.rejects(moveToApp(db, send, { at, appOnly: true, paused: true }), /WHATSAPP_PAUSA/);
  assert.equal(msgs.length, 1);
});

test("la mudanza: a quien hablaba por WhatsApp, una vez, el link para entrar a la app; nunca a quien ya la tiene o se dio de baja", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const [whatsapp, inApp, baja, invited, paused] = ["+56911110001", "+56911110002", "+56911110003", "+56911110004", "+56911110005"];
  for (const phone of [whatsapp, inApp, baja, invited, paused]) await tools.guardar_preferencias({ phone, resumen: "vendedor" });
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at) VALUES ('h', ?, ?, ?)").run(inApp, now(), now());
  pauseUser(db, baja, "baja");
  pauseUser(db, paused, "pedido");
  db.prepare("UPDATE users SET app_invites = 1 WHERE phone = ?").run(invited);
  const msgs: Array<Parameters<Sender>[0]> = [];
  const send: Sender = async (m) => {
    msgs.push(m);
    return m.to === paused || m.template ? { status: 202, id: msgs.length } : { status: 422, code: "outside_window" };
  };
  const at = new Date("2026-12-10T15:00:00Z");

  // Sin --enviar solo cuenta; sin APP_ONLY no sale nada, para que nadie siga conversando por WhatsApp.
  assert.deepEqual(await moveToApp(db, send, { dryRun: true, at }), { to: 2, sent: 0, failed: 0, errors: [] });
  await assert.rejects(moveToApp(db, send, { at, appOnly: false }), /APP_ONLY/);
  assert.equal(msgs.length, 0);

  const out = await moveToApp(db, send, { at, appOnly: true });
  assert.deepEqual(out, { to: 2, sent: 2, failed: 0, errors: [] });
  assert.deepEqual([...new Set(msgs.map((m) => m.to))].sort(), [whatsapp, paused]);
  // Con la ventana cerrada, la plantilla con el link en el botón; con la ventana abierta, el texto con el link.
  const template = msgs.find((m) => m.template)!.template!;
  assert.equal(template.name, config.vatio.moveTemplate);
  assert.deepEqual(template.params, []);
  assert.equal(redeemAppLink(db, template.buttons![0]!.params[0]!, at.getTime()), whatsapp);
  assert.match(msgs.find((m) => m.to === paused)!.text, /^Ahora Chamba es una app para iPhone y Android[\s\S]*\n\nhttps:\/\/holachamba\.com\/a\/[\w-]{24}\n\nSirve una vez y por una semana\.$/);
  // Cuenta como su primera invitación, y no se repite.
  assert.equal((db.prepare("SELECT app_invites AS n FROM users WHERE phone = ?").get(whatsapp) as { n: number }).n, 1);
  assert.equal((await moveToApp(db, send, { dryRun: true, at })).to, 0);
});

test("el anuncio del App Store: una vez a quien habló por WhatsApp y no tiene la app, aunque ya lo hayan invitado y WhatsApp esté en pausa", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const [whatsapp, invited, inApp, baja, open, otherCountry] = ["+56911120001", "+56911120002", "+56911120003", "+56911120004", "+56911120005", "+56911120006"];
  for (const phone of [whatsapp, invited, inApp, baja, open, otherCountry]) await tools.guardar_preferencias({ phone, resumen: "vendedor" });
  await tools.guardar_preferencias({ phone: "app_cl_0123456789abcdef0124", resumen: "vendedor" });
  // Uno de un país que todavía no está abierto.
  db.prepare("UPDATE users SET country = 'AR' WHERE phone = ?").run(otherCountry);
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at) VALUES ('h', ?, ?, ?)").run(inApp, now(), now());
  pauseUser(db, baja, "baja");
  db.prepare("UPDATE users SET app_invites = 1 WHERE phone = ?").run(invited);
  const msgs: Array<Parameters<Sender>[0]> = [];
  const send: Sender = async (m) => {
    msgs.push(m);
    return m.to === open || m.template ? { status: 202, id: msgs.length } : { status: 422, code: "outside_window" };
  };

  // A las 6 de la mañana en Chile no le toca a nadie todavía; sin --enviar solo cuenta.
  const early = await announceIphone(db, send, { at: new Date("2026-12-11T09:00:00Z") });
  assert.deepEqual(early, { to: 0, later: 3, other_countries: 1, sent: 0, failed: 0, errors: [], announced: 0, joined: 0 });
  const at = new Date("2026-12-11T15:00:00Z");
  assert.deepEqual(await announceIphone(db, send, { dryRun: true, at }), { to: 3, later: 0, other_countries: 1, sent: 0, failed: 0, errors: [], announced: 0, joined: 0 });
  assert.equal(msgs.length, 0);

  const out = await announceIphone(db, send, { at });
  assert.deepEqual(out, { to: 3, later: 0, other_countries: 1, sent: 3, failed: 0, errors: [], announced: 3, joined: 0 });
  assert.deepEqual([...new Set(msgs.map((m) => m.to))].sort(), [whatsapp, invited, open].sort());
  // Con la ventana cerrada, la plantilla con el link en el botón; con la ventana abierta, el texto con el link.
  const template = msgs.find((m) => m.to === whatsapp && m.template)!.template!;
  assert.equal(template.name, config.vatio.iphoneTemplate);
  assert.deepEqual(template.params, []);
  assert.equal(redeemAppLink(db, template.buttons![0]!.params[0]!, at.getTime()), whatsapp);
  const text = msgs.find((m) => m.to === open)!.text;
  assert.match(text, /^¡Por fin! 🎉 Chamba ya está en el App Store[\s\S]*Bájala con este link y entras[\s\S]*\n\nhttps:\/\/holachamba\.com\/a\/[\w-]{24}\n\nSirve una vez y por una semana\.$/);
  assert.match(IPHONE_TEMPLATE_BODY, /Toca el botón para bajarla/);

  // No se repite, y cuenta a quienes entran a la app con su link.
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at) VALUES ('h2', ?, ?, ?)").run(whatsapp, now(), now());
  assert.deepEqual(await announceIphone(db, send, { dryRun: true, at }), { to: 0, later: 0, other_countries: 1, sent: 0, failed: 0, errors: [], announced: 3, joined: 1 });
});

test("Vatio pregunta quién es un número de WhatsApp: la misma identidad que la app, solo con la firma del webhook", async () => {
  const { createHmac, generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const identityKey = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const secret = "whsec_prueba";
  const at = Date.parse("2026-12-01T12:00:00Z");
  const t = Math.floor(at / 1000);
  const raw = JSON.stringify({ event: "contact.identify", channel: "whatsapp", phone: "+56911223344", workspace: "chambeando", environment: "live" });
  const sig = (s: string, ts = t, body = raw) => `t=${ts},v1=${createHmac("sha256", s).update(`${ts}.${body}`).digest("hex")}`;

  const ok = vatioIdentify(raw, `${sig("otro")},${sig(secret)}`, { secret, identityKey, at });
  assert.equal(ok.status, 200);
  const claims = JSON.parse(Buffer.from((ok.body as { identity: string }).identity.split(".")[1]!, "base64url").toString());
  assert.equal(claims.sub, phoneId("+56911223344"));
  assert.equal(claims.phone_number, "+56911223344");
  assert.equal(claims.aud, config.vatio.workspace);
  // Con WhatsApp cerrado a gente nueva, solo se identifica a quien ya tiene su búsqueda: alguien nuevo queda anónimo.
  assert.equal(vatioIdentify(raw, sig(secret), { secret, identityKey, at, known: () => true }).status, 200);
  assert.equal(vatioIdentify(raw, sig(secret), { secret, identityKey, at, known: () => false }).status, 404);
  // Firma mala, vieja, o sin secreto configurado: no se contesta quién es.
  assert.equal(vatioIdentify(raw, sig("otro"), { secret, identityKey, at }).status, 401);
  assert.equal(vatioIdentify(raw, sig(secret, t - 600), { secret, identityKey, at }).status, 401);
  assert.equal(vatioIdentify(raw, undefined, { secret, identityKey, at }).status, 401);
  assert.equal(vatioIdentify(raw, sig(secret), { secret: "", identityKey, at }).status, 404);
  const ig = JSON.stringify({ event: "contact.identify", channel: "instagram", phone: "" });
  assert.equal(vatioIdentify(ig, sig(secret, t, ig), { secret, identityKey, at }).status, 404);
  // Los demás eventos del webhook (el ping de test_webhook) se reciben y se ignoran, si vienen firmados.
  const ping = JSON.stringify({ id: "evt_1", type: "ping", workspace: "chambeando", environment: "live", data: {} });
  assert.deepEqual(vatioIdentify(ping, sig(secret, t, ping), { secret, identityKey, at }), { status: 200, body: { ok: true } });
  assert.equal(vatioIdentify(ping, sig("otro", t, ping), { secret, identityKey, at }).status, 401);
});

test("push a iOS directo por APNs, y cada dispositivo por el canal de su plataforma", async () => {
  const { createServer } = await import("node:http2");
  const { generateKeyPairSync, verify } = await import("node:crypto");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const seen: Array<{ path: string; topic: string; auth: string; body: string }> = [];
  const apple = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ path: req.headers[":path"] as string, topic: req.headers["apns-topic"] as string, auth: req.headers.authorization as string, body });
      const token = (req.headers[":path"] as string).split("/").pop();
      if (token === "bueno") return res.writeHead(200).end();
      if (token === "viejo") return res.writeHead(410, { "content-type": "application/json" }).end('{"reason":"Unregistered"}');
      res.writeHead(500).end("{}");
    });
  }).listen(0);
  const origin = `http://127.0.0.1:${(apple.address() as AddressInfo).port}`;
  try {
    const send = apnsSender({
      keyId: "KEY123",
      teamId: "37AKWW8NZ2",
      key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
      topic: "com.holachamba.app",
      hosts: { production: origin, sandbox: origin },
    });
    const msg = { titulo: "Encontré un aviso nuevo para ti", texto: "Contador", datos: { pantalla: "avisos" } };
    assert.equal(await send({ token: "bueno", platform: "ios" }, msg), "ok");
    assert.equal(await send({ token: "viejo", platform: "ios-sandbox" }, msg), "invalid");
    await assert.rejects(send({ token: "falla", platform: "ios" }, msg), /APNs 500/);
    assert.equal(seen[0]!.path, "/3/device/bueno");
    assert.equal(seen[0]!.topic, "com.holachamba.app");
    assert.deepEqual(JSON.parse(seen[0]!.body), { aps: { alert: { title: msg.titulo, body: "Contador" }, sound: "default" }, pantalla: "avisos" });
    // El JWT ES256 del equipo, firmado con la llave .p8, y el mismo en los envíos siguientes.
    const jwt = seen[0]!.auth.replace(/^bearer /, "");
    const [h, p, s] = jwt.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(h!, "base64url").toString()), { alg: "ES256", kid: "KEY123" });
    assert.equal(JSON.parse(Buffer.from(p!, "base64url").toString()).iss, "37AKWW8NZ2");
    assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url")));
    assert.equal(seen[1]!.auth, seen[0]!.auth);
  } finally {
    apple.close();
  }

  // Solo con Firebase, a un iPhone no se le intenta el push (no falla cada hora) ni le llega por WhatsApp: Chamba le
  // escribe en la app, sin notificación.
  const sent: string[] = [];
  const android = routedPush({ android: async (d) => (sent.push(d.token), "ok") })!;
  assert.deepEqual([...android.platforms!], ["android"]);
  const both = routedPush({ android: async () => "ok", ios: async (d) => (sent.push(`ios:${d.token}`), "ok") })!;
  assert.equal(await both({ token: "x", platform: "ios-sandbox" }, { titulo: "", texto: "", datos: {} }), "ok");
  assert.deepEqual(sent, ["ios:x"]);
  assert.equal(routedPush({}), null);

  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56933330000";
  await tools.guardar_preferencias({ phone, resumen: "contador" });
  await addJob(db, { id: "z", title: "Contador z" });
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'z', 1, 'pending', ?) ON CONFLICT DO NOTHING").run(phone, now());
  db.prepare("INSERT INTO app_sessions (token_hash, phone, created_at, seen_at, push_token, platform) VALUES ('h', ?, ?, ?, 'tok-ios', 'ios')").run(phone, now(), now());
  const channels: Array<string | undefined> = [];
  const send: Sender = async (m) => (channels.push(m.channel), { status: 202, mode: "text", id: 1 });
  const r = await notifyAll(db, send, { at: new Date("2026-11-23T15:00:00Z"), push: android, whatsapp: true, replied: async () => false });
  assert.equal(r.app, 1);
  assert.equal(r.failed, 0);
  assert.deepEqual(channels, ["app"]);
  assert.deepEqual(sent, ["ios:x"]); // ningún push nuevo
  // Lo mismo con la app sin notificaciones activadas (una sesión sin token de push).
  db.prepare("UPDATE app_sessions SET push_token = NULL, platform = NULL").run();
  await addJob(db, { id: "y", title: "Contador y" });
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'y', 1, 'pending', ?)").run(phone, now());
  const off = await notifyAll(db, send, { at: new Date("2026-11-24T15:00:00Z"), push: android, whatsapp: true, replied: async () => false });
  assert.equal(off.app, 1);
  assert.deepEqual(channels, ["app", "app"]);
  // Sin conversación en la app ni notificaciones, esperan.
  await addJob(db, { id: "x", title: "Contador x" });
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, 'x', 1, 'pending', ?)").run(phone, now());
  const none = await notifyAll(db, async () => ({ status: 422, code: NO_APP_CHAT }), {
    at: new Date("2026-11-25T15:00:00Z"), push: android, whatsapp: true, replied: async () => false,
  });
  assert.equal(none.held, 1);
});

test("un aviso que alguien encontró cerrado deja de ofrecerse, también a quien lo tenía pendiente", async () => {
  const db = openDb(":memory:");
  await addJob(db, { id: "a", title: "Contador general" });
  await addJob(db, { id: "b", title: "Contador junior" });
  const tools = createTools(db, fakeEmbed, null);
  const [one, other, third] = ["+56911110101", "+56911110102", "+56911110103"];
  const saved = await tools.guardar_preferencias({ phone: one, resumen: "contador" });
  const closed = saved.avisos[0]!.id;
  await tools.guardar_preferencias({ phone: other, resumen: "contador" });
  db.prepare("UPDATE deliveries SET status = 'pending' WHERE phone = ? AND job_id = ?").run(other, closed);

  await tools.registrar_opinion({ phone: one, aviso_id: closed, util: true, cerrado: true, motivo: "ya no está disponible" });
  assert.equal((db.prepare("SELECT embedding FROM jobs WHERE id = ?").get(closed) as { embedding: unknown }).embedding, null);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status = 'pending'").get() as { n: number }).n, 0);
  const later = await tools.guardar_preferencias({ phone: third, resumen: "contador" });
  assert.ok(!later.avisos.some((a) => a.id === closed));
  // Quien ya lo recibió conserva el link.
  assert.equal(recordClick(db, linkToken(one, closed)), `https://x/${closed}`);
});

test("un texto libre que se pasa del largo se corta en vez de rechazar la llamada", async () => {
  const db = openDb(":memory:");
  const tools = createTools(db, fakeEmbed, null);
  const phone = "+56911110104";
  const saved = await tools.guardar_preferencias({ phone, resumen: "r".repeat(1200), estudios: `${"Ingeniería comercial ".repeat(20)}fin`, nombre: "n".repeat(100) });
  assert.equal(saved.preferencias.resumen.length, 1000);
  assert.ok(saved.preferencias.estudios!.length <= 300 && saved.preferencias.estudios!.startsWith("Ingeniería comercial"));
  assert.equal(saved.preferencias.nombre!.length, 80);
  await assert.rejects(tools.guardar_preferencias({ phone, resumen: "  x " }), /resumen/);
});

test("guardar solo dónde busca o qué no quiere no vuelve a calcular los vectores, y un cargo nuevo calcula solo el suyo", async () => {
  const db = openDb(":memory:");
  const calls: string[][] = [];
  const counting: Embedder = async (texts, kind) => {
    calls.push(texts);
    return fakeEmbed(texts, kind);
  };
  const tools = createTools(db, counting, null);
  const phone = "+56911110105";
  await tools.guardar_preferencias({ phone, resumen: "contador", cargos: ["contador", "vendedor"] });
  assert.deepEqual(calls.map((c) => c.length), [3]);

  calls.length = 0;
  await tools.guardar_preferencias({ phone, comunas: ["Maipú"], sueldo_minimo: 600_000, excluir: ["call center"], modalidades: ["presencial"] });
  assert.deepEqual(calls, []);

  await tools.guardar_preferencias({ phone, cargos: ["contador", "enfermera"] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.length, 2); // el perfil, que nombra los cargos, y solo el cargo nuevo
  assert.equal(calls[0]![1], "enfermera");
  // Lo guardado es lo mismo que si se calculara todo de nuevo.
  const row = db.prepare("SELECT embedding, role_embeddings FROM users WHERE phone = ?").get(phone) as { embedding: Uint8Array; role_embeddings: Uint8Array };
  const [profile, ...roles] = await fakeEmbed([calls[0]![0]!, "contador", "enfermera"], "query");
  assert.deepEqual([...fromBlob(row.embedding)], [...profile!]);
  assert.deepEqual(queriesOf(row).map((v) => [...v]), roles.map((v) => [...v]));
});

test("la plantilla de avisos nuevos: la de antes con el total suelto, la nueva con la frase entera", () => {
  assert.deepEqual(templateParams("nuevos_avisos", 6, "Analista QA."), ["6", "Analista QA"]);
  assert.deepEqual(templateParams("nuevos_avisos_v2", 1, "Analista QA"), ["un aviso nuevo", "Analista QA"]);
  assert.deepEqual(templateParams("nuevos_avisos_v2", 3, "Analista QA"), ["3 avisos nuevos", "Analista QA y 2 más"]);
});

test("el juez con la persona esperando respeta su tope de tiempo: reintenta solo si alcanza", async () => {
  const user = {
    country: "CL", summary: "ventas", studies: null, first_job: null, job_kinds: [], roles: [], regions: [],
    modalities: [], modality_regions: {}, localities: [], min_salary: null, exclude: [],
  } as any;
  const job = { id: "a", title: "Vendedor", company: null, location: null, modality: null, job_type: null, salary: null, description: "" } as any;
  const timeouts: number[] = [];
  const flaky = modelJudge("x/juez", async (_prompt, _model, timeoutMs) => {
    timeouts.push(timeoutMs!);
    return timeouts.length === 1 ? "no es json" : '{"avisos":[{"n":1,"sirve":true,"motivo":"vende"}]}';
  });
  assert.deepEqual(await flaky(user, [], [job], { budgetMs: 15_000 }), [{ ok: true, reason: "vende" }]);
  assert.equal(timeouts.length, 2);
  assert.ok(timeouts.every((t) => t <= 15_000));
  // Sin tope, el de una corrida: 60 s por intento.
  timeouts.length = 0;
  await flaky(user, [], [job]);
  assert.equal(timeouts[0], 60_000);

  let tries = 0;
  const failing = modelJudge("x/juez", async () => {
    tries++;
    throw new Error("se acabó el tiempo");
  });
  await assert.rejects(failing(user, [], [job], { budgetMs: 2_000 }), /se acabó el tiempo/);
  assert.equal(tries, 1);

  // La búsqueda le pasa lo que queda del tope de config (lo que tardó en guardar se descuenta), y si el juez falla
  // entrega los más parecidos sin revisar.
  const db = openDb(":memory:");
  await addJob(db, { id: "v", title: "Vendedor de tienda" });
  const seen: Array<{ budgetMs?: number } | undefined> = [];
  const broken: Judge = async (_u, _p, _jobs, opts) => {
    seen.push(opts);
    throw new Error("caído");
  };
  const saved = await createTools(db, fakeEmbed, broken).guardar_preferencias({ phone: "+56911110106", resumen: "vendedor" });
  assert.equal(seen.length, 1);
  const budget = seen[0]!.budgetMs!;
  assert.ok(budget <= config.llm.interactiveBudgetMs && budget > config.llm.interactiveBudgetMs - 1_000, `le quedaban ${budget} ms`);
  assert.deepEqual(saved.avisos.map((a) => a.id), ["v"]);
});

test("OpenRouter usa siempre la clave principal y, si la rechaza, reintenta con la de respaldo", async () => {
  const keys: string[] = [];
  const reply = (status: number, content = "hola") =>
    new Response(status === 200 ? JSON.stringify({ choices: [{ message: { content } }] }) : '{"error":"sin saldo"}', { status });
  const fake = (statuses: Record<string, number>): typeof fetch => async (_url, init) => {
    const key = String((init!.headers as Record<string, string>).authorization).replace("Bearer ", "");
    keys.push(key);
    return reply(statuses[key]!, `con ${key}`);
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    // La principal anda: la de respaldo ni se toca.
    assert.equal(await openRouter("principal", "respaldo", fake({ principal: 200, respaldo: 200 }))("p", "m"), "con principal");
    assert.deepEqual(keys, ["principal"]);
    // La principal sin saldo: responde la de respaldo. Y la siguiente vez se parte de nuevo por la principal.
    keys.length = 0;
    const out = openRouter("principal", "respaldo", fake({ principal: 402, respaldo: 200 }));
    assert.equal(await out("p", "m"), "con respaldo");
    assert.equal(await out("p", "m"), "con respaldo");
    assert.deepEqual(keys, ["principal", "respaldo", "principal", "respaldo"]);
    // Las dos fallan: el error es el de la de respaldo.
    await assert.rejects(openRouter("principal", "respaldo", fake({ principal: 429, respaldo: 402 }))("p", "m"), /respondió 402/);
    // Sin clave de respaldo, el error de la principal, sin reintento.
    keys.length = 0;
    await assert.rejects(openRouter("principal", "", fake({ principal: 402 }))("p", "m"), /respondió 402/);
    assert.deepEqual(keys, ["principal"]);
    // Sin tiempo para otro intento, no se reintenta.
    keys.length = 0;
    await assert.rejects(openRouter("principal", "respaldo", fake({ principal: 500, respaldo: 200 }))("p", "m", 2_000), /respondió 500/);
    assert.deepEqual(keys, ["principal"]);
  } finally {
    console.error = quiet;
  }
});

test("después de un deploy la corrida espera su turno, salvo que el deploy haya cortado la anterior", () => {
  const db = openDb(":memory:");
  const hour = 3_600_000;
  const at = Date.parse("2026-12-01T20:30:00Z");
  assert.equal(firstRunIn(db, hour, at), 60_000);
  db.prepare("INSERT INTO ingest_runs (started_at, finished_at) VALUES (?, ?)").run("2026-12-01T20:00:00.000Z", "2026-12-01T20:10:00.000Z");
  assert.equal(firstRunIn(db, hour, at), 30 * 60_000);
  // Le tocaba en 30 segundos, o ya se pasó: al minuto, cuando el contenedor anterior ya se apagó.
  assert.equal(firstRunIn(db, hour, Date.parse("2026-12-01T20:59:30Z")), 60_000);
  assert.equal(firstRunIn(db, hour, Date.parse("2026-12-01T23:00:00Z")), 60_000);
  // La última quedó a medias.
  db.prepare("INSERT INTO ingest_runs (started_at) VALUES (?)").run("2026-12-01T20:20:00.000Z");
  assert.equal(firstRunIn(db, hour, at), 60_000);
});

test("/health responde 503 mientras carga el modelo, para que kamal-proxy no le pase tráfico", async () => {
  let ready = false;
  const server = createApp(openDb(":memory:"), fakeEmbed, "k", null, "", {}, {}, () => ready).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/health`)).status, 503);
    ready = true;
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { ok: boolean }).ok, true);
  } finally {
    server.close();
  }
});

test("cada portal dice si un aviso sigue publicado", async () => {
  const seen: Array<{ url: string; opts?: ProbeOptions }> = [];
  const reply = (status: number, body = "", location: string | null = null) =>
    async (url: string, opts?: ProbeOptions): Promise<Probe> => (seen.push({ url, opts }), { status, body, location });
  const json = (o: unknown) => reply(200, JSON.stringify(o));

  // Computrabajo: uno cerrado redirige a la búsqueda de su cargo; otra redirección no dice nada. Con HEAD.
  assert.equal(await computrabajoOpen("https://cl.computrabajo.com/ofertas-de-trabajo/a-ABC", reply(200)), true);
  assert.equal(seen.at(-1)!.opts?.method, "HEAD");
  assert.equal(await computrabajoOpen("u", reply(301, "", "https://mx.computrabajo.com/trabajo-de-vendedor-en-chihuahua#57040E54D764E18F61373E686DCF3405&domv")), false);
  assert.equal(await computrabajoOpen("u", reply(301, "", "https://cl.computrabajo.com/ofertas-de-trabajo/oferta-de-trabajo-de-otro-ABC")), null);

  // Jobint: la ficha del aviso, con el sitio y el referer que pide Cloudflare.
  assert.equal(await jobintOpen("bumeran-pe", "1118685898", json({ aviso: { estado: "activo" } })), true);
  assert.equal(seen.at(-1)!.url, "https://www.bumeran.com.pe/api/candidates/fichaAvisoNormalizada/1118685898");
  assert.equal(seen.at(-1)!.opts?.headers?.["x-site-id"], "BMPE");
  assert.equal(seen.at(-1)!.opts?.headers?.referer, "https://www.bumeran.com.pe/empleos.html");
  assert.equal(await jobintOpen("laborum", "1", json({ aviso: { estado: "vencido" } })), false);
  assert.equal(await jobintOpen("laborum", "1", reply(404)), false);
  assert.equal(await jobintOpen("laborum", "1", json({})), null);

  assert.equal(await trabajandoOpen("6157368", json({ estadoOferta: "PUBLICADA" })), true);
  assert.equal(await trabajandoOpen("6132368", json({ estadoOferta: "DESACTIVADA" })), false);
  assert.equal(await trabajandoOpen("5000000", reply(404, '{"statusCode":404}')), false);

  // BNE: validada y publicada hasta hoy o después, en la fecha de Chile.
  assert.equal(await bneOpen("1", "2026-12-02", json({ estadoOferta: "Validada", fecPublicacionFin: "2026-12-02" })), true);
  assert.equal(await bneOpen("1", "2026-12-02", json({ estadoOferta: "Validada", fecPublicacionFin: "2026-12-01" })), false);
  assert.equal(await bneOpen("1", "2026-12-02", json({ estadoOferta: "Desactivada", fecPublicacionFin: "2027-01-01" })), false);
  assert.equal(await bneOpen("1", "2026-12-02", reply(404)), false);
  assert.equal(await bneOpen("1", "2026-12-02", json({ mensaje: "otra cosa" })), null);

  // Chiletrabajos responde 200 también por un aviso cerrado.
  const posting = '<script type="application/ld+json">{"@type":"JobPosting","title":"Bodeguero"}</script>';
  assert.equal(await chiletrabajosOpen("u", reply(200, `<html>${posting}</html>`)), true);
  assert.equal(await chiletrabajosOpen("u", reply(200, "<p>Este anuncio ha expirado o ha sido desactivado por el empleador.</p>")), false);
  assert.equal(await chiletrabajosOpen("u", reply(200, "<html>otra página</html>")), null);

  assert.equal(await magnetoOpen("u", reply(200)), true);
  assert.equal(seen.at(-1)!.opts?.method, "HEAD");
  assert.equal(await magnetoOpen("u", reply(410)), false);
});

test("la corrida revisa primero lo que está por mandarse, cierra lo que se cerró y no insiste con un portal que bloquea", async () => {
  const db = openDb(":memory:");
  const at = new Date("2026-12-02T15:00:00Z");
  const ago = (h: number) => new Date(at.getTime() - h * 3_600_000).toISOString();
  await addJob(db, { id: "trabajando:1", title: "Contador A" }, ago(48));
  await addJob(db, { id: "trabajando:2", title: "Contador B" }, ago(48));
  await addJob(db, { id: "trabajando:3", title: "Contador C" }, ago(5 * 24));
  await addJob(db, { id: "trabajando:4", title: "Contador D" }, ago(24));
  await addJob(db, { id: "trabajando:5", title: "Contador E" }, ago(1));
  await addJob(db, { id: "computrabajo-cl:A", title: "Contador F" }, ago(48));
  // Get on Board cierra lo suyo con el listado entero: no se revisa aviso por aviso.
  await addJob(db, { id: "getonboard-cl:x", title: "Contador G" }, ago(10 * 24));
  const user = db.prepare("INSERT INTO users (phone, country, summary, active, matched_until, created_at, updated_at) VALUES (?, 'CL', 'x', 1, ?, ?, ?)");
  const pending = db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, ?, ?, 'pending', ?)");
  const phone = "+56911110201";
  user.run(phone, ago(0), ago(0), ago(0));
  for (const [id, score] of [["trabajando:2", 0.9], ["trabajando:1", 0.8], ["trabajando:5", 0.95], ["computrabajo-cl:A", 0.7]] as const) {
    pending.run(phone, id, score, ago(2));
  }

  // Los pendientes por puntaje (menos el recién llegado), y después lo que lleva más de tres días sin revisar.
  assert.deepEqual(dueJobs(db, ["trabajando"], 10, at).map((j) => j.id), ["trabajando:2", "trabajando:1", "trabajando:3"]);
  assert.deepEqual(dueJobs(db, ["trabajando"], 1, at).map((j) => j.id), ["trabajando:2"]);

  // De cada persona, solo sus PENDING_PER_USER pendientes de más puntaje son urgentes.
  const other = "+56911110202";
  user.run(other, ago(0), ago(0), ago(0));
  for (let i = 0; i <= PENDING_PER_USER; i++) {
    await addJob(db, { id: `magneto:${i}`, title: `Vendedor ${i}` }, ago(48));
    pending.run(other, `magneto:${i}`, 1 - i / 100, ago(2));
  }
  assert.equal(dueJobs(db, ["magneto"], 100, at).length, PENDING_PER_USER);

  const asked: string[] = [];
  const checks: Record<string, Check> = {
    trabajando: async (j) => (asked.push(j.source_id), j.source_id === "trabajando:2" ? false : j.source_id === "trabajando:3" ? null : true),
    "computrabajo-cl": async () => {
      throw new HttpError("https://cl.computrabajo.com/x", 403);
    },
  };
  const report = await checkLiveness(db, { checks, at, pause: async () => {} });
  assert.deepEqual(report.trabajando, { checked: 3, closed: 1, unknown: 1 });
  assert.match(report.computrabajo!.error!, /403/);
  assert.deepEqual(asked, ["trabajando:2", "trabajando:1", "trabajando:3"]);
  // El cerrado deja de ofrecerse y sale de los pendientes; el bloqueado queda para la próxima corrida.
  assert.equal((db.prepare("SELECT embedding FROM jobs WHERE id = 'trabajando:2'").get() as { embedding: unknown }).embedding, null);
  assert.equal(db.prepare("SELECT 1 FROM deliveries WHERE job_id = 'trabajando:2'").get(), undefined);
  const checkedAt = (id: string) => (db.prepare("SELECT checked_at FROM jobs WHERE id = ?").get(id) as { checked_at: string | null }).checked_at;
  assert.equal(checkedAt("trabajando:1"), at.toISOString());
  const answer = (id: string) => (db.prepare("SELECT checked_open FROM jobs WHERE id = ?").get(id) as { checked_open: number | null }).checked_open;
  assert.deepEqual(["trabajando:1", "trabajando:2", "trabajando:3"].map(answer), [1, 0, null]);
  assert.equal(checkedAt("computrabajo-cl:A"), null);

  // Revisado, no se vuelve a preguntar hasta que pasan las horas de un pendiente (o los días de uno que no lo es). Para
  // entonces también le toca al que había llegado recién.
  assert.deepEqual(dueJobs(db, ["trabajando"], 10, at), []);
  const later = new Date(at.getTime() + (PENDING_EVERY_HOURS + 1) * 3_600_000);
  assert.deepEqual(dueJobs(db, ["trabajando"], 10, later).map((j) => j.id), ["trabajando:5", "trabajando:1"]);
});

test("cada fuente que no recorre su listado entero tiene cómo revisar si un aviso sigue publicado", () => {
  const checks = liveChecks();
  const keys = Object.keys(sources(openDb(":memory:")));
  assert.ok(keys.length > 5);
  // Los feeds traen todos sus avisos vigentes en cada lectura.
  assert.deepEqual(keys.filter((k) => !checks[k] && !/^(getonboard-[a-z]{2}|empleospublicos)$/.test(k) && !(k in FEEDS)), []);
});

test("la revisión de lo que se ofrece en las búsquedas no gasta en avisos de más de un mes, que ya no se muestran", async () => {
  const db = openDb(":memory:");
  const at = new Date("2026-12-02T15:00:00Z");
  const ago = (days: number) => new Date(at.getTime() - days * 86_400_000).toISOString();
  await addJob(db, { id: "trabajando:viejo", title: "Contador A" }, ago(40));
  await addJob(db, { id: "trabajando:sin-fecha", title: "Contador B" }, ago(40));
  await addJob(db, { id: "trabajando:reciente", title: "Contador C" }, ago(20));
  await addJob(db, { id: "trabajando:pendiente", title: "Contador D" }, ago(40));
  const published = db.prepare("UPDATE jobs SET published_at = ? WHERE id = ?");
  published.run(ago(40).slice(0, 10), "trabajando:viejo");
  published.run(ago(40).slice(0, 10), "trabajando:pendiente");
  published.run(ago(20), "trabajando:reciente");
  db.prepare("INSERT INTO users (phone, country, summary, active, matched_until, created_at, updated_at) VALUES (?, 'CL', 'x', 1, ?, ?, ?)")
    .run("+56911110203", ago(0), ago(0), ago(0));
  db.prepare("INSERT INTO deliveries (phone, job_id, score, status, created_at) VALUES (?, ?, 0.9, 'pending', ?)")
    .run("+56911110203", "trabajando:pendiente", ago(1));
  // El viejo no sale en ninguna búsqueda; el pendiente, aunque sea viejo, está por mandarse. Sin fecha no se descarta.
  assert.deepEqual(dueJobs(db, ["trabajando"], 10, at).map((j) => j.id), ["trabajando:pendiente", "trabajando:sin-fecha", "trabajando:reciente"]);
});

// Feeds XML de portales (src/sources/feed.ts): el mismo archivo que le dan a Jooble o a Indeed.

const JOOBLE_FEED = `<?xml version="1.0" encoding="utf-8"?>
<jobs>
  <job id="4821">
    <link><![CDATA[https://www.portal.cl/oferta/4821?ref=feed]]></link>
    <name><![CDATA[Vendedor/a part time]]></name>
    <region><![CDATA[Recoleta, Región Metropolitana]]></region>
    <description><![CDATA[<p>Atención de clientes en tienda.</p><ul><li>Sin experiencia</li></ul>]]></description>
    <pubdate>28.11.2026</pubdate>
    <updated>29.11.2026</updated>
    <salary><![CDATA[$450.000 líquido]]></salary>
    <company><![CDATA[Tiendas Sur SpA]]></company>
    <expire>28.12.2026</expire>
    <jobtype><![CDATA[Part-time]]></jobtype>
  </job>
</jobs>`;

const INDEED_FEED = `<?xml version="1.0" encoding="utf-8"?>
<source>
  <publisher>Portal</publisher>
  <job>
    <title><![CDATA[Desarrollador Junior]]></title>
    <date><![CDATA[Fri, 27 Nov 2026 14:00:00 GMT]]></date>
    <referencenumber><![CDATA[DEV-77]]></referencenumber>
    <url><![CDATA[https://empleos.portal.mx/dev-77]]></url>
    <company><![CDATA[Software MX]]></company>
    <city><![CDATA[Guadalajara]]></city>
    <state><![CDATA[Jalisco]]></state>
    <country><![CDATA[MX]]></country>
    <description>&lt;b&gt;Programar&lt;/b&gt; en TypeScript &amp; Node</description>
    <salary><![CDATA[$18,000 - $22,000 al mes]]></salary>
    <jobtype><![CDATA[fulltime]]></jobtype>
    <experience><![CDATA[1 año]]></experience>
    <remotetype><![CDATA[Fully remote]]></remotetype>
  </job>
</source>`;

test("Feed: lee un aviso de un feed de Jooble", () => {
  const items = parseFeed(JOOBLE_FEED);
  assert.equal(items.length, 1);
  const job = feedJob("portal", "CL", items[0]!)!;
  assert.equal(job.id, "portal:4821");
  assert.equal(job.source, "portal");
  assert.equal(job.title, "Vendedor/a part time");
  assert.equal(job.company, "Tiendas Sur SpA");
  assert.equal(job.location, "Recoleta, Región Metropolitana");
  assert.equal(job.region, "metropolitana");
  assert.equal(job.job_type, "Part-time");
  assert.equal(job.salary, 450000);
  assert.equal(job.published_at, "2026-11-28");
  // El link conserva lo suyo y suma de dónde viene la visita.
  assert.equal(job.url, "https://www.portal.cl/oferta/4821?ref=feed&utm_source=holachamba&utm_medium=referral");
  assert.equal(job.description, "Sueldo: $450.000 líquido.\n\nAtención de clientes en tienda.\nSin experiencia");
  assert.equal(salaryLine(job), "Sueldo: $450.000 líquido.");
});

test("Feed: lee un aviso de un feed de Indeed, con el HTML escapado y el lugar en ciudad y estado", () => {
  const job = feedJob("portal-mx", "MX", parseFeed(INDEED_FEED)[0]!)!;
  assert.equal(job.id, "portal-mx:DEV-77");
  assert.equal(job.location, "Guadalajara, Jalisco");
  assert.equal(job.modality, "remoto");
  // Un aviso remoto sirve en cualquier región.
  assert.equal(job.region, null);
  assert.equal(jobKind(job.job_type, job.title), "full_time");
  assert.equal(job.salary, 22000);
  assert.equal(job.published_at, "2026-11-27T14:00:00.000Z");
  assert.equal(job.description, "Sueldo: $18,000 - $22,000 al mes.\n\nExperiencia: 1 año.\n\nProgramar en TypeScript & Node");
  const office = feedJob("portal-mx", "MX", { ...parseFeed(INDEED_FEED)[0]!, remotetype: "" })!;
  assert.equal(office.region, "jalisco");
});

test("Feed: lee un aviso del feed de trabajodirecto, con el sueldo anidado, requisitos, área y Ley de Inclusión", () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<source>
  <publisher>Portal</publisher>
  <job>
    <id>9001</id>
    <title><![CDATA[Garzón/a]]></title>
    <url><![CDATA[https://portal.cl/empleo/garzon-valparaiso-9001?utm_source=holachamba&utm_medium=agregador&utm_campaign=feed]]></url>
    <company><![CDATA[Restorán Puerto]]></company>
    <city><![CDATA[Valparaíso]]></city>
    <region><![CDATA[Valparaíso]]></region>
    <country>CL</country>
    <category><![CDATA[Hotelería Turismo y Gastronomía]]></category>
    <jobtype><![CDATA[Part-Time & Full-Time]]></jobtype>
    <description><![CDATA[<p>Atención de mesas.</p>]]></description>
    <requirements><![CDATA[<p>- Disponibilidad fines de semana.</p>]]></requirements>
    <salary currency="CLP"><min>600000</min><max>600000</max><text><![CDATA[600000]]></text></salary>
    <vacancies>2</vacancies>
    <inclusion_law>true</inclusion_law>
    <date>2026-12-02T11:21:48-03:00</date>
    <expiration>2027-02-15</expiration>
  </job>
</source>`;
  const item = parseFeed(xml)[0]!;
  const job = feedJob("portal", "CL", item)!;
  assert.equal(job.id, "portal:9001");
  // El link ya trae sus UTM: quedan las del portal.
  assert.equal(job.url, "https://portal.cl/empleo/garzon-valparaiso-9001?utm_source=holachamba&utm_medium=agregador&utm_campaign=feed");
  assert.equal(job.location, "Valparaíso");
  assert.equal(job.region, "valparaiso");
  assert.equal(job.salary, 600000);
  // Con las dos jornadas, sirve para quien busca cualquiera.
  assert.equal(jobKind(job.job_type, job.title), null);
  assert.equal(jobKind("Part-Time", "Garzón"), "part_time");
  assert.equal(job.published_at, "2026-12-02T11:21:48-03:00");
  assert.equal(
    job.description,
    "Sueldo: $600.000.\n\nÁrea: Hotelería Turismo y Gastronomía.\n\nAviso de la Ley de Inclusión, para personas con discapacidad." +
      "\n\nAtención de mesas.\n\nRequisitos:\n- Disponibilidad fines de semana.",
  );
  // Sin el texto del sueldo, se escribe con las cifras; "Otros" no es un área.
  const bare = feedJob("portal", "CL", { ...item, "salary.text": "", "salary.min": "600000", "salary.max": "750000", category: "Otros", inclusion_law: "false", requirements: "" })!;
  assert.equal(bare.salary, 750000);
  assert.equal(bare.description, "Sueldo: $600.000 - $750.000.\n\nAtención de mesas.");
});

test("Feed: los elementos anidados no se confunden con los del aviso, y sin título o link no hay aviso", () => {
  const [item] = parseFeed(`<jobs><job><title>Cajero</title><company><name>Súper Uno</name></company>
    <location><city>Talca</city><region>Maule</region></location><url>https://p.cl/1</url><id>1</id>
    <description><p>HTML sin CDATA</p></description><salary/></job></jobs>`);
  const job = feedJob("p", "CL", item!)!;
  assert.equal(job.title, "Cajero");
  assert.equal(job.company, "Súper Uno");
  assert.equal(job.location, "Talca, Maule");
  assert.equal(job.region, "maule");
  assert.equal(job.description, "HTML sin CDATA");
  assert.equal(job.salary, null);
  assert.equal(feedJob("p", "CL", { name: "Sin link" }), null);
  assert.equal(feedJob("p", "CL", { name: "Link raro", link: "javascript:alert(1)" }), null);
  // Sin id, el link es el id.
  assert.equal(feedJob("p", "CL", { name: "Sin id", link: "https://p.cl/x" })!.id, "p:https://p.cl/x");
  assert.equal(withUtm("https://p.cl/x?utm_source=otro"), "https://p.cl/x?utm_source=otro&utm_medium=referral");
});

test("Feed: el sueldo es cifra solo si es al mes y en moneda local", () => {
  assert.deepEqual(feedSalary("Entre $600.000 y $750.000", "CL"), { salary: 750000, line: "Sueldo: Entre $600.000 y $750.000." });
  assert.deepEqual(feedSalary("$5.000 por hora", "CL"), { salary: null, line: "Sueldo: $5.000 por hora." });
  assert.deepEqual(feedSalary("$35.000 diarios", "CL"), { salary: null, line: "Sueldo: $35.000 diarios." });
  assert.deepEqual(feedSalary("USD 1.200", "CL"), { salary: null, line: "Sueldo: USD 1.200." });
  assert.deepEqual(feedSalary("$650 mil", "CL"), { salary: null, line: "Sueldo: $650 mil." });
  // "media jornada" no es "por día".
  assert.equal(feedSalary("$400.000 media jornada", "CL").salary, 400000);
  // Un tope mal escrito ("600.0000") se lee como el resto del rango.
  assert.equal(feedSalary("$600.0000 - $650.000", "CL").salary, 650000);
  // Una cifra sola se escribe como plata.
  assert.deepEqual(feedSalary("1500000", "CL"), { salary: 1500000, line: "Sueldo: $1.500.000." });
  assert.deepEqual(feedSalary("$18000", "MX"), { salary: 18000, line: "Sueldo: $18,000." });
  // Muy poco para un mes: es por día o por hora aunque no lo diga.
  assert.deepEqual(feedSalary("25000", "CL"), { salary: null, line: "Sueldo: $25.000." });
  // Lo que no da una cifra, o la da de relleno, no es sueldo.
  for (const empty of ["A convenir", "Consultar", "Acorde al mercado", "Honorarios a Convenir", "Sueldo acorde al mercado", "0", "2", "111", "11111111", "123456", "%", ""]) {
    assert.deepEqual(feedSalary(empty, "CL"), { salary: null, line: null }, empty);
  }
  assert.deepEqual(feedSalary("Mínimo + comisiones", "CL"), { salary: null, line: "Sueldo: Mínimo + comisiones." });
});

test("Feed: entiende las fechas de cada formato", () => {
  assert.equal(feedDate("05.03.2026"), "2026-03-05");
  assert.equal(feedDate("5/3/2026 14:30"), "2026-03-05 14:30");
  assert.equal(feedDate("2026-03-05T10:00:00-03:00"), "2026-03-05T10:00:00-03:00");
  assert.equal(feedDate("Thu, 05 Mar 2026 13:00:00 GMT"), "2026-03-05T13:00:00.000Z");
  assert.equal(feedDate("1772712000"), "2026-03-05T12:00:00.000Z");
  assert.equal(feedDate("pronto"), null);
  assert.equal(feedDate(""), null);
});

test("Feed: respeta la codificación que declara el XML", () => {
  const latin1 = Uint8Array.from(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><jobs><job><name>Técnico en mecánica</name></job></jobs>', "latin1"));
  assert.equal(parseFeed(decodeFeed(latin1, "text/xml; charset=utf-8"))[0]!.name, "Técnico en mecánica");
  const utf8 = new TextEncoder().encode("<jobs><job><name>Señalero</name></job></jobs>");
  assert.equal(parseFeed(decodeFeed(utf8, null))[0]!.name, "Señalero");
});

test("Feed: trae lo nuevo, del más nuevo al más viejo, sin lo vencido, lo viejo ni lo de otro país, y lista todo lo vigente", async () => {
  // Fechas de Jooble (DD.MM.AAAA) contadas desde hoy: el corte de MAX_AGE_DAYS depende del día.
  const ago = (days: number) => {
    const [y, m, d] = new Date(Date.parse(`${localNow("CL").date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10).split("-");
    return `${d}.${m}.${y}`;
  };
  const job = (id: string, extra = "") =>
    `<job id="${id}"><name>Cargo ${id}</name><link>https://p.cl/${id}</link><region>Talca, Maule</region>${extra}</job>`;
  const xml = `<jobs>
    ${job("viejo", `<pubdate>${ago(20)}</pubdate>`)}
    ${job("nuevo", `<pubdate>${ago(1)}</pubdate>`)}
    ${job("sin-fecha")}
    ${job("conocido", `<pubdate>${ago(2)}</pubdate>`)}
    ${job("antiguo", `<pubdate>${ago(45)}</pubdate>`)}
    ${job("vencido", "<expire>01.01.2026</expire>")}
    ${job("otherCountry", "<country>Perú</country>")}
    ${job("nuevo", `<pubdate>${ago(1)}</pubdate>`)}
    <job id="roto"><name>Sin link</name></job>
  </jobs>`;
  const site = { name: "Portal", url: "https://p.cl/feed.xml", country: "CL" as const };
  const urls: string[] = [];
  const source = feed("p", { site, get: async (url) => (urls.push(url), { xml, etag: null }) });
  const res = await source({ maxPages: 1, isKnown: (id) => id === "p:conocido" });
  assert.deepEqual(urls, ["https://p.cl/feed.xml"]);
  assert.deepEqual(res.jobs.map((j) => j.id), ["p:nuevo", "p:viejo", "p:sin-fecha"]);
  // Lo de hace más de un mes no se guarda (no se le mandaría a nadie), pero sigue publicado.
  assert.deepEqual(res.listed, ["p:viejo", "p:nuevo", "p:sin-fecha", "p:conocido", "p:antiguo"]);
  assert.equal(res.invalid, 1);
  assert.equal(res.note, "1 vencidos; 1 de hace más de 30 días; 1 de otro país");
  // Con tope, lo que no cabe queda para la próxima corrida, que no lo conoce todavía.
  const capped = await feed("p", { site, get: async () => ({ xml, etag: null }), maxNew: 1 })({ maxPages: 1, isKnown: () => false });
  assert.deepEqual(capped.jobs.map((j) => j.id), ["p:nuevo"]);
  assert.match(capped.note!, /^3 nuevos quedan para la próxima corrida/);
  // Un feed sin avisos se rompió: es un error, y no cierra nada.
  await assert.rejects(
    feed("p", { site, get: async () => ({ xml: "<html>Mantención</html>", etag: null }) })({ maxPages: 1, isKnown: () => false }),
    /no trajo avisos/,
  );
});

test("Feed: lo pide con el ETag de la última lectura, salvo que hayan quedado avisos para la próxima corrida", async () => {
  const xml = `<jobs><job id="1"><name>Uno</name><link>https://p.cl/1</link></job><job id="2"><name>Dos</name><link>https://p.cl/2</link></job></jobs>`;
  const site = { name: "Portal", url: "https://p.cl/etag.xml", country: "CL" as const };
  const sent: Array<string | undefined> = [];
  const get = async (_url: string, etag?: string) => (sent.push(etag), etag === '"v1"' ? null : { xml, etag: '"v1"' });
  // Quedó uno pendiente: la próxima lo vuelve a pedir entero.
  await feed("p", { site, get, maxNew: 1 })({ maxPages: 1, isKnown: () => false });
  const all = await feed("p", { site, get })({ maxPages: 1, isKnown: () => false });
  assert.equal(all.jobs.length, 2);
  // Sin nada pendiente, el portal responde 304: nada nuevo y nada que cerrar.
  const same = await feed("p", { site, get })({ maxPages: 1, isKnown: () => false });
  assert.deepEqual(sent, [undefined, undefined, '"v1"']);
  assert.deepEqual(same, { jobs: [], pages: 1, invalid: 0, note: "sin cambios" });
});

test("Firebase acepta la cuenta de servicio aunque la llave llegue con los saltos de línea escapados", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const account = (key: string) => JSON.stringify({ project_id: "p", client_email: "c@p.iam.gserviceaccount.com", private_key: key });
  assert.equal(typeof fcmSender(account(pem)), "function");
  assert.equal(typeof fcmSender(account(pem.replace(/\n/g, "\\n"))), "function");
  assert.throws(() => fcmSender(account("no es una llave")));
});
