// `npm run measure`: what loading WealthView costs on a phone. Starts the built server in demo mode on a temporary
// data folder and loads pages in Chromium at phone size, counting the bytes that really cross the network (packed,
// headers included) per request, plus script time, heap and DOM size. Cold = empty browser cache, warm = the same
// page loaded again. Writes the numbers as JSON to the path given as the first argument (default: stdout only); more
// arguments are screen ids (overview, history, ...) to measure only those.
// Run with tsx (it imports the TypeScript screen list).
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { DEMO_PASSWORD } from '../server/src/auth/cliPassword.ts';
import { SCREENS, SHOTS, VIEWPORTS } from '../web/src/screens.ts';
import { withDemoServer } from './demo-server.mjs';

const ONLY = process.argv.slice(3);
/** One shot per signed-in screen. */
const PAGES = SHOTS.filter((shot) => shot.auth && SCREENS.some((screen) => screen.id === shot.id) && (ONLY.length === 0 || ONLY.includes(shot.id)));

function phoneContext(browser) {
  return browser.newContext({ viewport: VIEWPORTS.phone, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark' });
}

/** Counts every request of the page from now on. `stop()` gives the totals. */
async function watch(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  const requests = new Map();
  const redirects = [];
  cdp.on('Network.requestWillBeSent', ({ requestId, request, type, redirectResponse }) => {
    // A redirect keeps its request id: its answer (headers only) is counted as a request of its own.
    if (redirectResponse) redirects.push({ url: requests.get(requestId)?.url ?? redirectResponse.url, type: 'Redirect', bytes: redirectResponse.encodedDataLength, plain: 0, cached: false });
    requests.set(requestId, { url: request.url, type, bytes: 0, plain: 0, cached: false });
  });
  cdp.on('Network.requestServedFromCache', ({ requestId }) => {
    const entry = requests.get(requestId);
    if (entry) entry.cached = true;
  });
  cdp.on('Network.dataReceived', ({ requestId, dataLength }) => {
    const entry = requests.get(requestId);
    if (entry) entry.plain += dataLength;
  });
  cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
    const entry = requests.get(requestId);
    if (entry) entry.bytes = encodedDataLength;
  });
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
  const before = await metrics();
  return {
    async stop() {
      const after = await metrics();
      const list = [...redirects, ...requests.values()].filter((entry) => !entry.url.startsWith('data:'));
      const byType = {};
      for (const entry of list) byType[entry.type] = (byType[entry.type] ?? 0) + entry.bytes;
      await cdp.detach();
      return {
        bytes: list.reduce((sum, entry) => sum + entry.bytes, 0),
        plainBytes: list.reduce((sum, entry) => sum + entry.plain, 0),
        requests: list.length,
        networkRequests: list.filter((entry) => !entry.cached && entry.bytes > 0).length,
        byType,
        scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000),
        taskMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000),
        heapKb: Math.round(after.JSHeapUsedSize / 1024),
        domNodes: after.Nodes,
        list: list.map(({ url, type, bytes, plain, cached }) => ({ url: url.replace(/^https?:\/\/[^/]+/, ''), type, bytes, plain, cached })).sort((a, b) => b.bytes - a.bytes),
      };
    },
  };
}

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => !document.querySelector('[data-loading]'), null, { timeout: 15_000 });
  // Late requests (logos after the first paint, the update check).
  await page.waitForTimeout(600);
  await page.waitForLoadState('networkidle');
}

async function load(context, url) {
  const page = await context.newPage();
  const watcher = await watch(context, page);
  await page.goto(url);
  await settle(page);
  const result = await watcher.stop();
  await page.close();
  return result;
}

async function signedIn(browser, base) {
  const context = await phoneContext(browser);
  const login = await context.request.post(`${base}/api/auth/login`, { data: { password: DEMO_PASSWORD } });
  if (!login.ok()) throw new Error(`Demo login failed with HTTP ${login.status()}`);
  return context;
}

async function measure(browser, base) {
  const results = {};

  // The first visit ever: the login page, the password typed in, the overview.
  {
    const context = await phoneContext(browser);
    const page = await context.newPage();
    let watcher = await watch(context, page);
    await page.goto(`${base}/`);
    await page.waitForSelector('input[type="password"]');
    await settle(page);
    results['first visit: login page'] = await watcher.stop();
    watcher = await watch(context, page);
    await page.fill('input[type="password"]', DEMO_PASSWORD);
    await page.keyboard.press('Enter');
    await page.waitForSelector('main');
    await settle(page);
    results['first visit: sign in to overview'] = await watcher.stop();
    await context.close();
  }

  // Every page: cold (signed in, empty cache), warm (loaded again), and reached by a tap inside the open app.
  for (const shot of PAGES) {
    const context = await signedIn(browser, base);
    results[`cold ${shot.id}`] = await load(context, base + shot.url);
    results[`warm ${shot.id}`] = await load(context, base + shot.url);
    await context.close();
  }

  // Walking through the app once it is open: what each further page costs.
  {
    const context = await signedIn(browser, base);
    const page = await context.newPage();
    await page.goto(`${base}/`);
    await settle(page);
    for (const shot of PAGES.filter((item) => item.url !== '/')) {
      const watcher = await watch(context, page);
      // A client-side navigation, as a tap on a link does.
      await page.evaluate((url) => {
        window.history.pushState({}, '', url);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, shot.url);
      await settle(page);
      results[`in-app ${shot.id}`] = await watcher.stop();
    }
    await context.close();
  }
  return results;
}

const kb = (bytes) => (bytes / 1024).toFixed(1).padStart(8);

async function main(base) {
  let browser;
  try {
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    const results = await measure(browser, base);
    console.log(`${'scenario'.padEnd(36)}${'KB sent'.padStart(8)}${'KB plain'.padStart(9)}${'reqs'.padStart(6)}${'script ms'.padStart(10)}${'heap KB'.padStart(9)}${'DOM'.padStart(7)}`);
    for (const [name, r] of Object.entries(results)) {
      console.log(`${name.padEnd(36)}${kb(r.bytes)}${kb(r.plainBytes).padStart(9)}${String(r.networkRequests).padStart(6)}${String(r.scriptMs).padStart(10)}${String(r.heapKb).padStart(9)}${String(r.domNodes).padStart(7)}`);
    }
    if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(results, null, 1));
  } finally {
    await browser?.close();
  }
}

withDemoServer(main).catch((error) => {
  console.error(error);
  process.exit(1);
});
