// Helpers for the price tests: an in-memory database with entries, and the real HTTP layer on a fake fetch.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset, Market, SourceKind } from '@wealthview/shared';
import { DEFAULT_ALLOWED_HOSTS, loadConfig, type Config } from '../config';
import type { Db } from '../db/db';
import { memoryDb } from '../db/testing';
import { createHttp } from '../http/index';
import { KNOWN_COINS } from './assets';
import { silentLog, TEST_DATA_DIR } from '../testServer';

export { memoryDb, silentLog };

export function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')) as T;
}

interface FakeCall {
  url: URL;
  headers: Record<string, string>;
  body: string | null;
  /** Time of the fake clock in ms. */
  time: number;
}

/** The real RateLimitedHttp (allowlist, limiter) with a fake fetch and a fake clock, so tests never wait or call out. */
export function fakeHttp(handler: (url: URL) => Response | Promise<Response>) {
  const calls: FakeCall[] = [];
  let time = 0;
  const http = createHttp({
    allowedHosts: DEFAULT_ALLOWED_HOSTS,
    clock: { now: () => time, sleep: async (ms) => void (time += ms) },
    fetch: (async (input: URL, init?: RequestInit) => {
      calls.push({ url: new URL(input), headers: { ...(init?.headers as Record<string, string> | undefined) }, body: typeof init?.body === 'string' ? init.body : null, time });
      return handler(new URL(input));
    }) as unknown as typeof fetch,
  });
  return { http, calls };
}

export const jsonResponse = (body: unknown, status = 200) => Response.json(body, { status });

let keyDir: string | null = null;
let keyFiles = 0;

export function testConfig(now: string, coingeckoKey: string | null = 'test-key'): Config {
  let coingeckoKeyFile: string | null = null;
  if (coingeckoKey !== null) {
    if (!keyDir) {
      const dir = mkdtempSync(join(tmpdir(), 'wv-prices-'));
      process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
      keyDir = dir;
    }
    coingeckoKeyFile = join(keyDir, `coingecko-${keyFiles++}.key`);
    writeFileSync(coingeckoKeyFile, `${coingeckoKey}\n`);
  }
  // No market history before the first entry: these tests pin the first-entry rules (service.test.ts tests the history).
  return { ...loadConfig({ WV_DATA_DIR: TEST_DATA_DIR }), coingeckoKeyFile, priceHistoryFrom: null, now: () => new Date(now) };
}

/** A crypto asset; `markets` is a price source found automatically (as if resolved already, held on Kraken like addEntry's source). */
export function coin(id: string, priceRef: Asset['priceRef'] = null, markets?: Market[]): Asset {
  const autoPrice = markets ? { ref: { markets }, note: null, resolvedAt: '2026-01-01T00:00:00.000Z', withCoingecko: true, heldOn: ['kraken' as const], settled: true } : null;
  return { id, symbol: id, name: id, kind: 'crypto', decimals: 8, priceRef, autoPrice, hidden: false };
}

/** A registry coin the search found on no exchange: CoinGecko only, by its fixed id. */
export function registryCoin(id: string): Asset {
  const asset = coin(id, null, []);
  asset.autoPrice = { ...asset.autoPrice!, ref: { coingeckoId: KNOWN_COINS[id]!.coingeckoId } };
  return asset;
}

/** A coin priced from its Binance pair against USDT, with the registry's CoinGecko id as the resolver adds it. */
export function binanceCoin(id: string): Asset {
  const asset = coin(id, null, [{ venue: 'binance', symbol: `${id}USDT`, quote: 'USDT' }]);
  const coingeckoId = KNOWN_COINS[id]?.coingeckoId;
  if (coingeckoId && asset.autoPrice?.ref) asset.autoPrice.ref.coingeckoId = coingeckoId;
  return asset;
}

export function fiat(id: string): Asset {
  return { id, symbol: id, name: id, kind: 'fiat', decimals: 2, priceRef: { fiat: id }, hidden: false };
}

/** Adds the asset (unless it exists) and one entry of it on `day`, held in the source of that kind. */
export function addEntry(db: Db, asset: Asset, day: string, kind: SourceKind = 'kraken'): void {
  db.prepare('INSERT OR IGNORE INTO source (id, kind, name, created_at) VALUES (?, ?, ?, ?)').run(kind, kind, kind, day);
  db.prepare("INSERT OR IGNORE INTO account (id, source_id, external_id, name, type) VALUES (?, ?, 'x', 'Spot', 'exchange')").run(`${kind}-account`, kind);
  db.prepare('INSERT OR IGNORE INTO asset (id, symbol, name, kind, decimals, price_ref_json, auto_price_json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    asset.id,
    asset.symbol,
    asset.name,
    asset.kind,
    asset.decimals,
    asset.priceRef ? JSON.stringify(asset.priceRef) : null,
    asset.autoPrice ? JSON.stringify(asset.autoPrice) : null,
  );
  const count = (db.prepare('SELECT COUNT(*) AS n FROM entry').get() as { n: number }).n;
  db.prepare(
    "INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount) VALUES (?, ?, ?, ?, ?, 'deposit', ?, '1')",
  ).run(`e${count}`, `${kind}-account`, `e${count}`, `${day}T12:00:00.000Z`, `g${count}`, asset.id);
}
