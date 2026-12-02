// La página que muestra holachamba.com/a/<token> (el link para entrar a la app que Chamba manda por WhatsApp) cuando
// la app no está instalada: lleva a la tienda y explica cómo entrar después. No es una página del sitio (no va en
// site/, sin navbar ni footer): es un paso del camino a la app. String.raw: el script de la página lleva barras
// invertidas que un template literal se comería.
export const ENTRAR_HTML = String.raw`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Entra a Chamba · Hola Chamba</title>
<!-- El link lleva un token para entrar a la cuenta de alguien: que no lo indexen, no lo mande el Referer a las
     tiendas y no lo registre la analítica (esta página no carga Umami). -->
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700;12..96,800&family=Instrument+Sans:wght@400;500;600&display=swap">
<style>
/* La página que abre el link de Chamba cuando la app no está instalada: lleva a la tienda y explica cómo entrar
   después. Con la app instalada, el teléfono abre la app y esta página no se ve. */
:root {
  --paper: #f2f5f1; --surface: #ffffff; --ink: #12241f; --muted: #54655f; --line: #d5ddd7; --marker: #ffd94a;
  --display: "Bricolage Grotesque", "Arial Narrow", system-ui, sans-serif;
  --body: "Instrument Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root { --paper: #0f1a17; --surface: #17251f; --ink: #edf3ee; --muted: #a3b3ab; --line: #2b3b34; color-scheme: dark; }
}
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 400 1.0625rem/1.55 var(--body); -webkit-font-smoothing: antialiased; }
main { max-width: 26rem; margin-inline: auto; padding: 48px max(20px, env(safe-area-inset-right, 0px)) 40px max(20px, env(safe-area-inset-left, 0px)); }
.logo { display: inline-block; background: var(--marker); color: #12241f; font: 800 1.35rem/1 var(--display); padding: 10px 14px; border-radius: 10px; letter-spacing: -0.02em; text-decoration: none; }
h1 { font: 800 clamp(2rem, 8vw, 2.5rem)/1.05 var(--display); letter-spacing: -0.02em; margin: 32px 0 12px; text-wrap: balance; }
p { margin: 0 0 16px; color: var(--muted); }
.stores { display: grid; gap: 12px; margin: 28px 0; }
.btn { display: flex; align-items: center; justify-content: center; min-height: 52px; border-radius: 14px; font: 600 1.0625rem/1 var(--body); text-decoration: none; border: 0; cursor: pointer; width: 100%; }
.primary { background: var(--ink); color: var(--paper); }
.secondary { background: var(--surface); color: var(--ink); border: 1px solid var(--line); }
ol { margin: 0 0 24px; padding-left: 1.25rem; color: var(--muted); }
li { margin-bottom: 8px; }
[hidden] { display: none !important; }
:focus-visible { outline: 3px solid var(--marker); outline-offset: 3px; }
</style>
</head>
<body>
<main>
  <a class="logo" href="/">HolaChamba.com</a>
  <h1>Entra a Chamba en la app</h1>
  <p>Este link te deja entrar sin escribir tu número. Sirve una vez.</p>

  <div class="stores">
    <a class="btn primary" id="ios" href="https://apps.apple.com/app/id6841686265">Bajar en el App Store</a>
    <a class="btn primary" id="android" href="https://play.google.com/store/apps/details?id=com.holachamba.app">Bajar en Google Play</a>
  </div>

  <ol id="pasos-ios" hidden>
    <li>Baja Chamba del App Store. Al tocar el botón, tu link queda copiado.</li>
    <li>Abre Chamba y pega el link: entras con tu búsqueda, sin escribir nada.</li>
    <li>¿No lo tienes copiado? Vuelve a WhatsApp y toca otra vez el link que te mandó Chamba.</li>
  </ol>
  <ol id="pasos-android" hidden>
    <li>Baja Chamba de Google Play.</li>
    <li>Ábrela: entras sola, sin escribir nada.</li>
  </ol>
  <button class="btn secondary" id="copiar" type="button">Copiar el link</button>
</main>
<script>
  // Android: el token viaja por la tienda (Install Referrer) y la app entra sola al abrirse por primera vez.
  // iPhone no tiene eso: el botón del App Store copia el link antes de ir a la tienda, y en la app se pega (o se
  // vuelve a tocar el link).
  const token = location.pathname.split("/a/")[1]?.replace(/\/$/, "") ?? "";
  const ua = navigator.userAgent;
  const isAndroid = /Android/i.test(ua);
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const play = document.getElementById("android");
  if (token) play.href += "&referrer=" + encodeURIComponent(token);
  if (isAndroid) document.getElementById("ios").hidden = true;
  if (isIos) play.hidden = true;
  document.getElementById(isAndroid ? "pasos-android" : "pasos-ios").hidden = false;
  const appStore = document.getElementById("ios");
  appStore.addEventListener("click", async (event) => {
    event.preventDefault();
    try { await navigator.clipboard.writeText(location.href); } catch {}
    location.href = appStore.href;
  });
  const copiar = document.getElementById("copiar");
  copiar.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      copiar.textContent = "Link copiado";
    } catch {
      copiar.textContent = location.href;
    }
  });
</script>
</body>
</html>
`;
