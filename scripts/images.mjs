// `npm run images`: the pictures in docs/images, from the running demo (its data and its clock are always the same).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DEMO_PASSWORD } from '../server/src/auth/cliPassword.ts';
import { VIEWPORTS } from '../web/src/screens.ts';
import { withDemoServer } from './demo-server.mjs';

const FOLDER = fileURLToPath(new URL('../docs/images/', import.meta.url));
/** GitHub shows them small, and nobody waits for them. */
const MOST_BYTES = 80_000;
const IMAGES = [
  ['overview', '/', 'desktop'],
  ['investments', '/investments', 'desktop'],
  ['money', '/money', 'desktop'],
  ['plan', '/plan', 'desktop'],
  ['taxes', '/tax?year=2025', 'desktop'],
  ['overview-phone', '/', 'phone'],
  ['investments-phone', '/investments', 'phone'],
  ['money-phone', '/money', 'phone'],
];

/** As a WebP, as good as fits: the browser itself packs it. */
async function pictureOf(page) {
  const png = (await page.screenshot()).toString('base64');
  await page.goto('about:blank');
  for (let quality = 0.9; ; quality -= 0.05) {
    const data = await page.evaluate(async ([image, wanted]) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
      const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      return canvas.toDataURL('image/webp', wanted).split(',')[1];
    }, [png, quality]);
    const picture = Buffer.from(data, 'base64');
    if (picture.length < MOST_BYTES || quality <= 0.4) return { picture, quality: Math.round(quality * 100) };
  }
}

await withDemoServer(async (base) => {
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  try {
    for (const [name, url, view] of IMAGES) {
      const isPhone = view === 'phone';
      const context = await browser.newContext({ viewport: VIEWPORTS[view], deviceScaleFactor: isPhone ? 2 : 1, isMobile: isPhone, hasTouch: isPhone, colorScheme: 'dark' });
      await context.request.post(`${base}/api/auth/login`, { data: { password: DEMO_PASSWORD } });
      const page = await context.newPage();
      await page.goto(base + url, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => !document.querySelector('[data-loading]'));
      // Numbers count up and bars grow at first.
      await page.waitForTimeout(1500);
      const { picture, quality } = await pictureOf(page);
      if (picture.length >= MOST_BYTES) throw new Error(`${name} is ${picture.length} bytes even at quality ${quality}`);
      writeFileSync(`${FOLDER}${name}.webp`, picture);
      console.log(`${name}.webp  ${Math.round(picture.length / 1000)} KB, quality ${quality}`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});
