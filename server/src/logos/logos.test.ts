import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { BootResponse, LogosResponse } from '@wealthview/shared';
import { DEFAULT_ALLOWED_HOSTS, type Config } from '../config';
import { listAccounts } from '../db/repo/accounts';
import { insertMissingAssets, setAssetSettings } from '../db/repo/assets';
import { upsertEntries } from '../db/repo/entries';
import { createHttp, type Clock } from '../http/index';
import { addPrices, addSource, rawEntry, testServer } from '../sync/testing';
import { createTestServer, silentLog } from '../testServer';
import { cachedLogos, createLogoFetcher, logoDir, logoFile } from './index';

vi.mock('../engine/index', () => import('../sync/fakeEngine'));

/** A logo as CoinGecko serves it: 250 pixels wide. */
const PNG = await sharp({ create: { width: 250, height: 250, channels: 4, background: { r: 247, g: 147, b: 26, alpha: 1 } } }).png().toBuffer();
/** Starts like a PNG, but is none. */
const BROKEN_PNG = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(40, 1)]);
const FILES = ['bitcoin.128.webp', 'bitcoin.64.webp'];

async function sizeOf(file: string | Buffer): Promise<string> {
  const { format, width, height } = await sharp(file).metadata();
  return `${format} ${width}x${height}`;
}
const IMAGE = 'https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png';

/** A server with the exchange test data (BTC held) and a fetcher that writes into its own empty data folder. */
async function setup(answer: (url: URL) => Response, log = silentLog) {
  const server = await testServer();
  addPrices(server.db);
  await server.sync.syncNow(addSource(server, 'kraken'));
  await server.sync.idle();
  const config: Config = { ...server.config, demo: false, dataDir: mkdtempSync(join(tmpdir(), 'wv-logos-')) };
  const calls: string[] = [];
  let now = Date.parse('2026-03-10T12:00:00.000Z');
  const clock: Clock = { now: () => now, sleep: async (ms) => void (now += ms) };
  const http = createHttp({
    allowedHosts: DEFAULT_ALLOWED_HOSTS,
    clock,
    fetch: (async (input: string | URL | Request) => {
      calls.push(String(input));
      return answer(new URL(String(input)));
    }) as typeof fetch,
  });
  const fetcher = createLogoFetcher({ db: server.db, http, config: { ...config, now: () => new Date(now) }, log });
  return { server, config, fetcher, calls, later: (ms: number) => (now += ms) };
}

const coinInfo = (image: string) => new Response(JSON.stringify({ image: { large: image } }), { headers: { 'content-type': 'application/json' } });

/** CoinGecko's coin answer, and `image` from its image host. */
const imageAnswer = (image: () => Response) => (url: URL) => (url.hostname === 'api.coingecko.com' ? coinInfo(IMAGE) : image());
const pngAnswer = imageAnswer(() => new Response(PNG, { headers: { 'content-type': 'image/png' } }));

describe('logo cache', () => {
  it('fetches the logo of a held coin once from CoinGecko and lists it by symbol', async () => {
    const { server, config, fetcher, calls } = await setup(pngAnswer);
    await fetcher.refresh();
    expect(calls).toEqual([expect.stringMatching(/^https:\/\/api\.coingecko\.com\/api\/v3\/coins\/bitcoin\?/), IMAGE]);
    // Kept scaled to the sizes icons need, never as the 250 pixel original.
    expect(readdirSync(logoDir(config)).sort()).toEqual(FILES);
    expect(await sizeOf(join(logoDir(config), 'bitcoin.64.webp'))).toBe('webp 64x64');
    expect(await sizeOf(join(logoDir(config), 'bitcoin.128.webp'))).toBe('webp 128x128');
    expect(cachedLogos(server.db, config)).toEqual({ BTC: 'bitcoin' });
    expect(logoFile(config, 'bitcoin.64.webp')).toBe(join(logoDir(config), 'bitcoin.64.webp'));
    // Cached: no second call.
    await fetcher.refresh();
    expect(calls).toHaveLength(2);
    // A hidden coin is not listed.
    setAssetSettings(server.db, 'BTC', { hidden: true });
    expect(cachedLogos(server.db, config)).toEqual({});
  });

  it.each([
    ['an image on another host', () => coinInfo('https://evil.example.org/x.png'), /image host/],
    ['an SVG', imageAnswer(() => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })), /not PNG/],
    ['a file larger than 256 KB', imageAnswer(() => new Response(Buffer.concat([PNG, Buffer.alloc(300_000)]), { headers: { 'content-type': 'image/png' } })), /larger/],
    ['content that is not the declared type', imageAnswer(() => new Response('<html>', { headers: { 'content-type': 'image/png' } })), /does not match/],
    ['a file that is no image', imageAnswer(() => new Response(BROKEN_PNG, { headers: { 'content-type': 'image/png' } })), /./],
  ])('keeps nothing for %s', async (_name, answer, reason) => {
    const warn = vi.fn();
    const { config, fetcher, calls, later } = await setup(answer, { ...silentLog, warn });
    await fetcher.refresh();
    expect(logoFile(config, 'bitcoin.64.webp')).toBeNull();
    expect(existsSync(logoDir(config)) ? readdirSync(logoDir(config)) : []).toEqual([]);
    expect(warn).toHaveBeenCalledWith('Logo not cached', { coingeckoId: 'bitcoin', error: expect.stringMatching(reason) });
    expect(calls.some((call) => call.startsWith('https://evil.example.org'))).toBe(false);
    // Asked again only after a day.
    const count = calls.length;
    await fetcher.refresh();
    expect(calls).toHaveLength(count);
    later(24 * 3_600_000);
    await fetcher.refresh();
    expect(calls.length).toBeGreaterThan(count);
  });

  it('serves cached files from the own origin and refuses other names', async () => {
    const { server, config, fetcher } = await setup(pngAnswer);
    await fetcher.refresh();
    const withLogos = await createTestServer({ db: server.db, config: { ...server.config, dataDir: config.dataDir } });
    const list = (await withLogos.inject({ url: '/api/logos' })).json() as LogosResponse;
    expect(list).toEqual({ logos: { BTC: '/api/logos/bitcoin' } });
    for (const size of [64, 128]) {
      const file = await withLogos.inject({ url: `${list.logos.BTC!}.${size}.webp` });
      expect(file.statusCode).toBe(200);
      expect(file.headers['content-type']).toBe('image/webp');
      expect(await sizeOf(file.rawPayload)).toBe(`webp ${size}x${size}`);
    }
    for (const name of ['..%2Fwealthview.db', 'bitcoin.svg', 'bitcoin.png', 'bitcoin', 'bitcoin.32.webp', 'Bitcoin.64.webp', 'solana.64.webp']) {
      expect((await withLogos.inject({ url: `/api/logos/${name}` })).statusCode, name).toBe(404);
    }
    // Behind the login like every other route.
    expect((await withLogos.app.inject({ url: `${list.logos.BTC!}.64.webp` })).statusCode).toBe(401);
    // The start answer of the app carries the same list.
    const boot = (await withLogos.inject({ url: '/api/boot' })).json() as BootResponse;
    expect(boot).toMatchObject({ demo: false, displayMode: 'CHF', logos: list.logos });
  });

  it('gives a symbol that two different held coins share no logo, so neither shows the logo of the other', async () => {
    const { server, config, fetcher } = await setup(pngAnswer);
    await fetcher.refresh();
    expect(cachedLogos(server.db, config)).toEqual({ BTC: 'bitcoin' });
    // A token named BTC on Ethereum, held too.
    insertMissingAssets(server.db, [{ id: 'EVM:1:0xb7c', symbol: 'BTC', name: 'Fake Bitcoin', kind: 'crypto', decimals: 18 }]);
    const [account] = listAccounts(server.db);
    upsertEntries(server.db, account!.id, [rawEntry('spot', 'fake-1', '2026-03-06T10:00:00.000Z', 'deposit', 'EVM:1:0xb7c', '5')]);
    expect(cachedLogos(server.db, config)).toEqual({ BTC: '' });
    // The same coin twice (the token mapped to bitcoin too) keeps its logo.
    setAssetSettings(server.db, 'EVM:1:0xb7c', { priceRef: { coingeckoId: 'bitcoin' } });
    expect(cachedLogos(server.db, config)).toEqual({ BTC: 'bitcoin' });
    setAssetSettings(server.db, 'EVM:1:0xb7c', { priceRef: null });
    // A hidden coin still shows in Transactions: it still counts.
    setAssetSettings(server.db, 'EVM:1:0xb7c', { hidden: true });
    expect(cachedLogos(server.db, config)).toEqual({ BTC: '' });
    setAssetSettings(server.db, 'EVM:1:0xb7c', { hidden: false });
    const withLogos = await createTestServer({ db: server.db, config: { ...server.config, dataDir: config.dataDir } });
    expect((await withLogos.inject({ url: '/api/logos' })).json()).toEqual({ logos: { BTC: '' } });
  });

  it('scales the originals an older version kept, without asking CoinGecko again', async () => {
    const { server, config, fetcher, calls } = await setup(() => new Response('unreachable', { status: 500 }));
    mkdirSync(logoDir(config), { recursive: true });
    writeFileSync(join(logoDir(config), 'bitcoin.png'), PNG);
    // Not listed while only the original is there: its address would not exist.
    expect(cachedLogos(server.db, config)).toEqual({});
    // At the start of the server, before the first page asks for the logos.
    await fetcher.scaleOriginals();
    expect(calls).toEqual([]);
    expect(readdirSync(logoDir(config)).sort()).toEqual(FILES);
    expect(cachedLogos(server.db, config)).toEqual({ BTC: 'bitcoin' });
  });

  it('fetches a logo again when the original an older version kept cannot be read', async () => {
    const { config, fetcher, calls } = await setup(pngAnswer);
    mkdirSync(logoDir(config), { recursive: true });
    writeFileSync(join(logoDir(config), 'bitcoin.png'), BROKEN_PNG);
    await fetcher.scaleOriginals();
    // Kept: only an original with its scaled files is removed.
    expect(readdirSync(logoDir(config))).toEqual(['bitcoin.png']);
    await fetcher.refresh();
    expect(calls).toHaveLength(2);
    expect(readdirSync(logoDir(config)).sort()).toEqual([...FILES, 'bitcoin.png'].sort());
    // The next start finds the scaled files and removes the original.
    await fetcher.scaleOriginals();
    expect(readdirSync(logoDir(config)).sort()).toEqual(FILES);
  });

  it('uses a mapping the user set, and never runs in the demo', async () => {
    const { server, config, fetcher, calls } = await setup(pngAnswer);
    setAssetSettings(server.db, 'BTC', { priceRef: { coingeckoId: 'wrapped-bitcoin' } });
    await fetcher.refresh();
    expect(calls[0]).toMatch(/\/coins\/wrapped-bitcoin\?/);
    expect(cachedLogos(server.db, config)).toEqual({ BTC: 'wrapped-bitcoin' });
    const demo = createLogoFetcher({ db: server.db, http: createHttp({ allowedHosts: [] }), config: { ...config, demo: true, dataDir: join(config.dataDir, 'demo') }, log: silentLog });
    await demo.refresh();
    expect(existsSync(join(config.dataDir, 'demo'))).toBe(false);
  });
});
