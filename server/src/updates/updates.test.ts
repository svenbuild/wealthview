// Newer versions of WealthView and its Android app, from an invented GitHub.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BootResponse, SettingsResponse } from '@wealthview/shared';
import { loadConfig } from '../config';
import { createHttp } from '../http/index';
import { createTestServer } from '../testServer';
import { isNewer } from './index';

const REPO = 'https://github.com/svenbuild/wealthview';
const API = 'https://api.github.com/repos/svenbuild/wealthview/releases?per_page=30';
const APK = Buffer.from('an app');
const release = (version: string, body = '- **Faster** [start](https://example.org)\n- Smaller', more: object = {}) => ({ tag_name: `v${version}`, html_url: `${REPO}/releases/tag/v${version}`, body, draft: false, prerelease: false, assets: [], ...more });
const manifest = (versionName: string, versionCode: number, apk = APK) => ({ versionName, versionCode, sha256: createHash('sha256').update(apk).digest('hex'), size: apk.length, notes: 'New', publishedAt: '2027-01-02T10:00:00.000Z' });
const withApp = (version: string, code: number) => release(version, '- x', { assets: ['manifest.json', `wealthview-${code}.apk`].map((name) => ({ browser_download_url: `${REPO}/releases/download/v${version}/${name}` })) });

let folder: string;
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), 'wv-updates-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

async function wealthview(answers: Record<string, () => Response>, version = '1.2.0') {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const config = { ...loadConfig({ WV_DATA_DIR: folder }), version, webDir: join(folder, 'none') };
  let now = new Date('2027-01-05T10:00:00Z');
  config.now = () => now;
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    asked.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers)) });
    return answers[String(input)]?.() ?? new Response('', { status: 404 });
  }) as typeof globalThis.fetch;
  const clock = { now: () => 0, sleep: async () => {} };
  const { app, inject } = await createTestServer({ config, http: createHttp({ allowedHosts: config.allowedHosts, fetch, clock, defaultLimit: { capacity: 100, refillPerSec: 100 } }) });
  const choose = async (payload: object) => (await inject({ method: 'PUT', url: '/api/settings/updates', payload })).json() as SettingsResponse['updates'];
  const updates = async () => ((await inject({ url: '/api/settings' })).json() as SettingsResponse).updates;
  const later = (hours: number) => (now = new Date(now.getTime() + hours * 3_600_000));
  return { app, inject, asked, choose, updates, later };
}

it('knows which version is newer', () => {
  for (const [a, b] of [['1.2.1', '1.2.0'], ['1.10.0', '1.9.9'], ['2.0.0', '1.99.99'], ['1.2.0', '1.2.0-beta.3'], ['1.2.0-beta.10', '1.2.0-beta.2']] as const) expect([isNewer(a, b), isNewer(b, a)]).toEqual([true, false]);
  for (const odd of ['', 'latest', '1.2', '1.2.3.4', '1.2.x', '99999.0.0']) expect(isNewer(odd, '1.0.0')).toBe(false);
});

describe('a newer version', () => {
  it('is asked for once a day, says nothing about the user, and shows what is new', async () => {
    let list: object[] = [release('1.3.0'), release('1.4.0-beta.1', '- Try', { prerelease: true }), release('1.2.0'), release('1.9.0', '- secret', { draft: true }), release('1.8.0', '- fake', { html_url: 'https://evil.example/x' })];
    const { app, inject, asked, choose, updates, later } = await wealthview({ [API]: () => Response.json(list) });
    expect(await updates()).toEqual({ check: true, beta: false, newer: null });
    const found = { version: '1.3.0', notes: ['Faster start', 'Smaller'], security: false, url: `${REPO}/releases/tag/v1.3.0` };
    expect(await choose({ check: true })).toEqual({ check: true, beta: false, newer: found });
    expect(asked).toEqual([{ url: API, headers: { accept: 'application/vnd.github+json', 'user-agent': 'WealthView' } }]);
    expect(((await inject({ url: '/api/boot' })).json() as BootResponse).newer).toEqual(found);
    // Tried out only by who wants that; a closed hole is said also when a later version only changed other things.
    expect((await choose({ beta: true })).newer!.version).toBe('1.4.0-beta.1');
    list = [release('1.3.2', '- Colors'), release('1.3.1', '### Security\n- A hole is closed')];
    later(25);
    expect((await choose({ beta: false, check: true })).newer).toMatchObject({ version: '1.3.2', security: true });
    await app.close();
  });

  it('with a text made to keep the server busy costs no time', async () => {
    const { app, choose } = await wealthview({ [API]: () => Response.json([release('1.3.0', `- ${'['.repeat(100_000)}`)]) });
    const began = performance.now();
    expect((await choose({ check: true })).newer!.notes[0]).toHaveLength(300);
    expect(performance.now() - began).toBeLessThan(500);
    await app.close();
  });

  it('is not asked for when switched off, and a failure is only tried again later', async () => {
    const { app, asked, choose, updates } = await wealthview({});
    expect((await choose({ check: true })).newer).toBeNull();
    expect(asked).toHaveLength(1);
    expect(await choose({ check: false })).toEqual({ check: false, beta: false, newer: null });
    expect(asked).toHaveLength(1);
    expect((await updates()).check).toBe(false);
    await app.close();
  });
});

describe('the Android app of a release', () => {
  const files = (code: number, version: string, apk = APK) => ({
    [`${REPO}/releases/download/v${version}/manifest.json`]: () => new Response(null, { status: 302, headers: { location: `https://release-assets.githubusercontent.com/m${code}` } }),
    [`https://release-assets.githubusercontent.com/m${code}`]: () => Response.json(manifest(version, code)),
    [`${REPO}/releases/download/v${version}/wealthview-${code}.apk`]: () => new Response(null, { status: 302, headers: { location: `https://release-assets.githubusercontent.com/a${code}` } }),
    [`https://release-assets.githubusercontent.com/a${code}`]: () => new Response(new Uint8Array(apk)),
  });
  const ask = async (inject: Awaited<ReturnType<typeof wealthview>>['inject']) => (await inject({ url: '/api/app/android/manifest' })).statusCode;

  it('is fetched for a phone that asks, but none that is newer than the server', async () => {
    const { app, inject, choose } = await wealthview({ [API]: () => Response.json([withApp('1.3.0', 10300), withApp('1.2.0', 10200), withApp('1.1.0', 10100)]), ...files(10200, '1.2.0') });
    await choose({ check: true });
    expect(await ask(inject)).toBe(404);
    await expect.poll(() => ask(inject)).toBe(200);
    expect((await inject({ url: '/api/app/android/manifest' })).json()).toMatchObject({ versionCode: 10200 });
    expect((await inject({ url: '/api/app/android/apk/10200' })).rawPayload).toEqual(APK);
    await app.close();
  });

  it('leaves an app of its own alone that the operator put there, with another id or none', async () => {
    const dir = join(folder, 'releases', 'android');
    mkdirSync(dir, { recursive: true });
    const { app, inject, choose } = await wealthview({ [API]: () => Response.json([withApp('1.2.0', 10200)]), ...files(10200, '1.2.0'), 'https://release-assets.githubusercontent.com/m10200': () => Response.json({ ...manifest('1.2.0', 10200), appId: 'io.github.svenbuild.wealthview' }) });
    await choose({ check: true });
    for (const own of [{ appId: 'org.example.mine' }, {}]) {
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest('1.1.0', 10100), ...own }));
      for (let i = 0; i < 3; i += 1) {
        expect((await inject({ url: '/api/app/android/manifest' })).json()).toMatchObject({ versionCode: 10100 });
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
    }
    expect(existsSync(join(dir, 'wealthview-10200.apk'))).toBe(false);
    await app.close();
  });

  it('is not offered when it is not the one of its manifest, or comes from another place', async () => {
    const other = files(10200, '1.2.0', Buffer.from('a bad'));
    const { app, inject, choose, asked } = await wealthview({ [API]: () => Response.json([withApp('1.2.0', 10200)]), ...other });
    await choose({ check: true });
    await ask(inject);
    await expect.poll(() => asked.at(-1)!.url).toContain('/a10200');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await ask(inject)).toBe(404);
    expect(existsSync(join(folder, 'releases', 'android', 'manifest.json'))).toBe(false);
    await app.close();
    const away = await wealthview({ [API]: () => Response.json([withApp('1.2.0', 10200)]), [`${REPO}/releases/download/v1.2.0/manifest.json`]: () => new Response(null, { status: 302, headers: { location: 'https://evil.example/m' } }) });
    await away.choose({ check: true });
    await ask(away.inject);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(away.asked.some(({ url }) => url.includes('evil'))).toBe(false);
    await away.app.close();
  });

  it('is fetched again only after an hour when it was the wrong one', async () => {
    const { app, inject, choose, asked, later } = await wealthview({ [API]: () => Response.json([withApp('1.2.0', 10200)]), ...files(10200, '1.2.0', Buffer.from('a bad')) });
    await choose({ check: true });
    const fetched = () => asked.filter(({ url }) => url.endsWith('/a10200')).length;
    const askAndWait = async () => {
      await ask(inject);
      await new Promise((resolve) => setTimeout(resolve, 50));
    };
    for (let i = 0; i < 3; i++) await askAndWait();
    expect(fetched()).toBe(1);
    later(1);
    await askAndWait();
    expect(fetched()).toBe(2);
    await app.close();
  });

  it('leaves one alone that the operator has published', async () => {
    const { app, inject, choose, asked } = await wealthview({ [API]: () => Response.json([withApp('1.2.0', 10200)]), ...files(10200, '1.2.0') });
    await choose({ check: true });
    await ask(inject);
    await expect.poll(() => ask(inject)).toBe(200);
    const count = asked.length;
    await ask(inject);
    expect(asked).toHaveLength(count);
    expect(JSON.parse(readFileSync(join(folder, 'releases', 'android', 'manifest.json'), 'utf8'))).toMatchObject({ versionCode: 10200 });
    await app.close();
  });
});
