// Makes every app icon from the master logo assets/logo.svg (`npm run icons`, then commit the results).
// Writes: assets/icon.svg (favicon, README), assets/favicon.ico (16, 32, 48), assets/apple-touch-icon.png (180),
// the web app manifest assets/manifest.webmanifest with its icons (192, 512 and a 512 "maskable" one whose mark stays
// inside the safe circle that Android cuts out), the Android adaptive icon foreground (also its monochrome layer and the splash icon), the icon of its notifications and the mark inline in the
// bundled offline page (it cannot load other files, see web/android/shell-web/index.html).
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const BACKGROUND = '#000000'; // --bg in web/src/styles/tokens.css
const TILE_SIZE = 1024;
const MARK_WIDTH_IN_TILE = 0.8; // wide, so the mark stays readable at 16 px
const ANDROID_SIZE = 108; // adaptive icon canvas in dp; the 66 dp circle in the middle is always visible
const ANDROID_MARK_WIDTH = 56; // the corners of the mark stay inside the 66 dp circle
const MASKABLE_MARK_WIDTH_IN_TILE = 0.56; // inside the safe circle of a maskable icon (80 % of the tile)
const APP_NAME = 'WealthView';

const root = new URL('../', import.meta.url);
const file = (path) => new URL(path, root);

const master = readFileSync(file('assets/logo.svg'), 'utf8');
const [, , markWidth, markHeight] = master.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
const path = master.match(/ d="([^"]+)"/)[1];
const color = master.match(/fill="([^"]+)"/)[1];

/** Scale and offset that center the mark at `width` inside a `size` square. */
function placeMark(size, width) {
  const scale = width / markWidth;
  return { scale: round(scale), x: round((size - width) / 2), y: round((size - markHeight * scale) / 2) };
}

function round(value) {
  return Math.round(value * 10000) / 10000;
}

/** The mark at `share` of the width on the dark square. */
function tileSvg(share) {
  const tile = placeMark(TILE_SIZE, TILE_SIZE * share);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${TILE_SIZE} ${TILE_SIZE}">
  <rect width="${TILE_SIZE}" height="${TILE_SIZE}" fill="${BACKGROUND}"/>
  <path fill="${color}" transform="translate(${tile.x} ${tile.y}) scale(${tile.scale})" d="${path}"/>
</svg>
`;
}
const iconSvg = tileSvg(MARK_WIDTH_IN_TILE);
const maskableSvg = tileSvg(MASKABLE_MARK_WIDTH_IN_TILE);

// "Add to Home Screen" (Android, also read by iOS for the name): opens full screen like an app.
const manifest = {
  name: APP_NAME,
  short_name: APP_NAME,
  description: 'Net worth tracker',
  id: '/',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  orientation: 'any',
  background_color: BACKGROUND,
  theme_color: BACKGROUND,
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
  ],
};

function androidVector(size, width, fill, note) {
  const mark = placeMark(size, width);
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Made by scripts/icons.mjs from assets/logo.svg; do not edit. ${note} -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="${size}dp"
    android:height="${size}dp"
    android:viewportWidth="${size}"
    android:viewportHeight="${size}">
    <group
        android:translateX="${mark.x}"
        android:translateY="${mark.y}"
        android:scaleX="${mark.scale}"
        android:scaleY="${mark.scale}">
        <path
            android:fillColor="${fill}"
            android:pathData="${path}" />
    </group>
</vector>
`;
}
const launcherVector = androidVector(ANDROID_SIZE, ANDROID_MARK_WIDTH, color.toUpperCase(), 'The mark inside the 66dp safe zone of an adaptive icon.');
const messageVector = androidVector(24, 22, '#FFFFFF', 'The icon of a notification: Android uses only its shape.');

// The offline page gets the mark between two marker comments.
const offlinePage = file('web/android/shell-web/index.html');
const inlineMark = `<svg class="mark" viewBox="0 0 ${markWidth} ${markHeight}" aria-hidden="true"><path fill="${color}" d="${path}"/></svg>`;
const page = readFileSync(offlinePage, 'utf8');
const marked = /<!-- mark -->[\s\S]*?<!-- \/mark -->/;
if (!marked.test(page)) throw new Error('web/android/shell-web/index.html has no <!-- mark --> ... <!-- /mark --> block');

// PNG versions, drawn by Chromium from icon.svg (needs `npx playwright install chromium`, or an installed Chrome in CHROMIUM_PATH).
const icoSizes = [16, 32, 48];
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
let appleIcon, icoImages, appIcons, maskableIcon;
try {
  appleIcon = await renderPng(180);
  icoImages = await Promise.all(icoSizes.map((size) => renderPng(size)));
  appIcons = await Promise.all([192, 512].map((size) => renderPng(size)));
  maskableIcon = await renderPng(512, maskableSvg);
} finally {
  await browser.close();
}

// Everything is made before the first write, so a failure leaves the old icons as they were.
writeFileSync(file('assets/icon.svg'), iconSvg);
writeFileSync(file('web/android/app/src/main/res/drawable/ic_launcher_foreground.xml'), launcherVector);
writeFileSync(file('web/android/app/src/main/res/drawable/ic_message.xml'), messageVector);
writeFileSync(offlinePage, page.replace(marked, `<!-- mark -->${inlineMark}<!-- /mark -->`));
writeFileSync(file('assets/apple-touch-icon.png'), appleIcon);
writeFileSync(file('assets/favicon.ico'), ico(icoSizes, icoImages));
writeFileSync(file('assets/icon-192.png'), appIcons[0]);
writeFileSync(file('assets/icon-512.png'), appIcons[1]);
writeFileSync(file('assets/icon-maskable-512.png'), maskableIcon);
writeFileSync(file('assets/manifest.webmanifest'), `${JSON.stringify(manifest, null, 2)}
`);

async function renderPng(size, svg = iconSvg) {
  const tab = await browser.newPage({ viewport: { width: size, height: size } });
  await tab.setContent(`<body style="margin:0">${svg.replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `)}</body>`);
  const png = await tab.screenshot();
  await tab.close();
  return png;
}

/** An ICO file holding PNG images (supported by every browser since Windows Vista). */
function ico(sizes, pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach((png, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(sizes[index] % 256, entry); // width, 0 means 256
    header.writeUInt8(sizes[index] % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4); // color planes
    header.writeUInt16LE(32, entry + 6); // bits per pixel
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pngs]);
}

console.log('Icons written from assets/logo.svg.');
