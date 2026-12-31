// `npm run screenshots` (DESIGN.md 7.1): builds, starts the server in demo mode on a temporary data folder, logs in
// with the demo password and captures every shot of web/src/screens.ts at desktop 1440x900 and phone 390x844 into
// artifacts/screenshots/<owner>/<shot>-<desktop|phone>.png. Fails on console errors, failed network requests,
// HTTP errors and horizontal scroll at phone width. Shots with a state get rewritten server answers
// (scripts/screenshot-states.mjs); shots with a click show the screen after it (an open sheet); shots with a scrub
// hold a finger (phone, a real touch) or the mouse (desktop) on the first chart; shots with a zoom zoom into it first.
// Words after the command take only the shots whose id contains one of them: `npm run screenshots -- zoom privacy`.
// Run with tsx (it imports the TypeScript screen list).
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DEMO_PASSWORD } from '../server/src/auth/cliPassword.ts';
import { SHOTS, VIEWPORTS } from '../web/src/screens.ts';
import { withDemoServer } from './demo-server.mjs';
import { applyState, applySwitches } from './screenshot-states.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT_DIR = join(ROOT, 'artifacts', 'screenshots');
const PARALLEL_SHOTS = 6;

/** Holds a finger (phone: a touch that does not end) or the mouse on the first chart, at `share` of its width. */
async function scrub(context, page, share, phone) {
  const box = await page.locator('.u-over').first().boundingBox();
  const x = box.x + box.width * share;
  const y = box.y + box.height / 2;
  if (phone) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x - 10, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  } else {
    await page.mouse.move(x, y);
  }
  await page.waitForTimeout(200);
}

/**
 * Turns the first chart's Move button on and zooms into it (phone: a real two-finger pinch, desktop: the wheel); with
 * `back` the chart returns to its Values mode afterwards.
 */
async function zoom(context, page, phone, back) {
  const button = page.locator('.chart-move').first();
  await button.click();
  // The browser takes over the button's new touch rule with its next picture; no hand is faster than that.
  await page.waitForTimeout(300);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const box = await page.locator('.u-over').first().boundingBox();
  const x = box.x + box.width * 0.6;
  const y = box.y + box.height / 2;
  if (phone) {
    const cdp = await context.newCDPSession(page);
    const fingers = (apart) => [{ x: x - apart, y, id: 1 }, { x: x + apart, y, id: 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(20) });
    for (let apart = 30; apart <= 120; apart += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(apart) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(x, y);
    for (let notch = 0; notch < 6; notch++) await page.mouse.wheel(0, -250);
  }
  await page.waitForTimeout(200);
  if (back) await button.click({ timeout: 5000 });
}

async function capture(browser, base, loggedIn, viewportName, shot, failures) {
  const size = VIEWPORTS[viewportName];
  const phone = viewportName === 'phone';
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: phone ? 2 : 1,
    isMobile: phone,
    hasTouch: phone,
    colorScheme: 'dark',
    storageState: shot.auth ? loggedIn : undefined,
  });
  try {
    const name = `${shot.owner}/${shot.id}-${viewportName}`;
    const problems = [];
    const page = await context.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
    });
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()} ${request.failure()?.errorText ?? ''}`));
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
    });

    await applyState(page, shot.state);
    await applySwitches(page, shot);
    await page.goto(base + shot.url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !document.querySelector('[data-loading]'), null, { timeout: 15_000 });
    if (shot.click) await page.locator(shot.click).first().click();
    // A sheet (opened by the click or by the URL) slides in: wait until the motion has ended, then shoot the screen
    // as it shows it rather than the whole page.
    const overlay = shot.click !== undefined || (await page.locator('[role="dialog"]').count()) > 0;
    if (overlay) await page.waitForTimeout(400);
    // Page content only (not the navigation), so a wrong screen cannot pass by its nav link.
    const content = page.locator('main, .center-screen, .banner, [role="dialog"], [role="tooltip"]');
    // The first visible match: the same text can also sit in a closed panel (e.g. a warning about that source).
    if (!(await content.getByText(shot.expectText).filter({ visible: true }).first().isVisible())) problems.push(`expected text "${shot.expectText}" not visible`);
    // Reported, not failed: some values are rightly not available, the review decides.
    const gaps = (await page.locator('main').allInnerTexts()).join('\n').match(/\bn\/a\b|No data[^\n]*/g) ?? [];
    if (gaps.length) console.log(`     ${shot.id}: ${gaps.length} x ${[...new Set(gaps)].join(', ')}`);
    if (phone) {
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      if (width > size.width) problems.push(`horizontal scroll: page is ${width}px wide at ${size.width}px`);
    }
    // A full-page shot keeps fixed bars where the first screen ends: the phone window is made as tall as the page,
    // so the tab bar sits at the bottom as on a phone.
    if (phone && !overlay) {
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      if (height > size.height) await page.setViewportSize({ width: size.width, height });
    }
    if (shot.zoom) await zoom(context, page, phone, shot.scrub !== undefined);
    if (shot.scrub !== undefined) await scrub(context, page, shot.scrub, phone);
    const file = join(OUT_DIR, `${name}.png`);
    mkdirSync(join(OUT_DIR, shot.owner), { recursive: true });
    await page.screenshot({ path: file, fullPage: !overlay });

    if (problems.length) failures.push(`${name}:\n  ${problems.join('\n  ')}`);
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name}.png`);
  } catch (error) {
    // One screen that cannot be shot does not stop the others.
    failures.push(`${shot.owner}/${shot.id}-${viewportName}:\n  ${String(error.message).split('\n')[0]}`);
    console.log(`FAIL ${shot.owner}/${shot.id}-${viewportName}.png`);
  } finally {
    // A page of a running import asks for its sources again and again: an answer still being rewritten (applyState) is no
    // failure of the shot.
    for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  }
}

/** The cookies of a demo login, so that every shot starts logged in. */
async function logIn(browser, base) {
  const context = await browser.newContext();
  const login = await context.request.post(`${base}/api/auth/login`, { data: { password: DEMO_PASSWORD } });
  if (!login.ok()) throw new Error(`Demo login failed with HTTP ${login.status()}`);
  const state = await context.storageState();
  await context.close();
  return state;
}

async function main(base) {
  const wanted = process.argv.slice(2);
  if (wanted.length === 0) rmSync(OUT_DIR, { recursive: true, force: true });
  // Several shots at once, each in a browser context of its own: most of the time a shot only waits for its page.
  const todo = Object.keys(VIEWPORTS).flatMap((viewportName) =>
    SHOTS.filter((shot) => (!shot.only || shot.only === viewportName) && (wanted.length === 0 || wanted.some((word) => shot.id.includes(word)))).map((shot) => [viewportName, shot]),
  );
  const total = todo.length;
  const failures = [];
  let browser;
  try {
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    const loggedIn = await logIn(browser, base);
    const worker = async () => {
      for (let next = todo.shift(); next; next = todo.shift()) await capture(browser, base, loggedIn, ...next, failures);
    };
    await Promise.all(Array.from({ length: PARALLEL_SHOTS }, worker));
  } finally {
    await browser?.close();
  }
  if (failures.length) {
    console.error(`\n${failures.length} of ${total} screenshots have problems:\n${failures.join('\n')}`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n${total} screenshots written to ${OUT_DIR}`);
}

withDemoServer(main).catch((error) => {
  console.error(error);
  process.exit(1);
});
