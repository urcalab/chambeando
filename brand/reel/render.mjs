// node render.mjs <reel.html> <outdir> [fps] [times...]
// Sin times: un PNG con alfa por cuadro (f00000.png…). Con times: solo esos instantes (t12.50.png), para revisar.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

const [html, out, fpsArg = '30', ...times] = process.argv.slice(2);
const fps = Number(fpsArg);
mkdirSync(out, { recursive: true });
const exe = `${os.homedir()}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const browser = await chromium.launch({ executablePath: exe });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
page.on('console', m => console.log('page:', m.text()));
page.on('pageerror', e => console.error('pageerror:', e.message));
await page.goto(pathToFileURL(html).href + '?capture');
const end = await page.evaluate(() => window.ready);
const shot = async (t, name) => {
  await page.evaluate(t => window.seek(t), t);
  await page.screenshot({ path: `${out}/${name}.png`, omitBackground: true });
};
if (times.length) {
  for (const t of times.map(Number)) await shot(t, `t${t.toFixed(2)}`);
} else {
  const n = Math.round(end * fps);
  const started = Date.now();
  for (let i = 0; i < n; i++) {
    await shot(i / fps, `f${String(i).padStart(5, '0')}`);
    if (i % 150 === 0) console.log(`${i}/${n} ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
}
await browser.close();
