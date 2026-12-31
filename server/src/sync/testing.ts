// Test helpers: an in-memory database with fake connectors, a fake price service, a controllable clock and
// the full server with a session. Test files replace the engine with ./fakeEngine through vi.mock.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connector, ConfigField, RateLimitedHttp, RawEntry, SourceKind } from '@wealthview/shared';
import { loadConfig } from '../config';
import { createFakeConnector, type FakeOptions, type FakeSourceData } from '../connectors/fake/index';
import { memoryDb } from '../db/testing';
import { insertMissingAssets } from '../db/repo/assets';
import { upsertDailyPrices, upsertLatestPrices } from '../db/repo/prices';
import { insertSource } from '../db/repo/sources';
import { createHttp } from '../http/index';
import type { PriceService } from '../prices/index';
import { generateMasterKey, sealSecrets, type MasterKey } from '../secrets/index';
import { createTestServer, silentLog, TEST_DATA_DIR } from '../testServer';
import { createSyncService } from './index';

export { silentLog };

/** Connector templates with stable fields (independent of the real connector packages). */
const TEMPLATES: Record<SourceKind, Pick<Connector, 'kind' | 'displayName' | 'configFields'>> = {
  kraken: {
    kind: 'kraken',
    displayName: 'Kraken',
    configFields: [
      { key: 'apiKey', label: 'API key', type: 'text', secret: true },
      { key: 'apiSecret', label: 'Private key', type: 'text', secret: true },
      { key: 'futuresKey', label: 'Futures key', type: 'text', secret: true, removableAs: 'Futures key' },
    ] satisfies ConfigField[],
  },
  revolutx: { kind: 'revolutx', displayName: 'Revolut X', configFields: [{ key: 'apiKey', label: 'API key', type: 'text', secret: true }] },
  onekey: { kind: 'onekey', displayName: 'OneKey', configFields: [{ key: 'wallets', label: 'Wallets', type: 'list' }] },
  revolut: { kind: 'revolut', displayName: 'Revolut', configFields: [{ key: 'privateKey', label: 'Private key', type: 'text', secret: true }] },
  finanzeninvest: { kind: 'finanzeninvest', displayName: 'Finanzen Invest', configFields: [] },
  raiffeisen: { kind: 'raiffeisen', displayName: 'Raiffeisen', configFields: [{ key: 'accounts', label: 'Accounts', type: 'list' }] },
};

export function fakeConnector(kind: SourceKind, data: FakeSourceData, options: FakeOptions = {}): Connector {
  return createFakeConnector(TEMPLATES[kind], data, options);
}

export function rawEntry(accountExternalId: string, externalId: string, time: string, kind: RawEntry['kind'], asset: string, amount: string, groupId = externalId): RawEntry {
  return { accountExternalId, externalId, time, groupId, kind, asset, amount, raw: { id: externalId } };
}

/** Exchange data used by most tests: deposits of CHF, a BTC buy, a reward and a balance snapshot. */
export const EXCHANGE_DATA: FakeSourceData = {
  accounts: [{ externalId: 'spot', name: 'Spot', type: 'exchange', chain: null, historyComplete: true }],
  entries: [
    rawEntry('spot', 'd1', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '1000'),
    rawEntry('spot', 't1-chf', '2026-03-02T10:00:00.000Z', 'trade', 'CHF', '-500', 't1'),
    rawEntry('spot', 't1-btc', '2026-03-02T10:00:00.000Z', 'trade', 'BTC', '0.01', 't1'),
    rawEntry('spot', 't1-fee', '2026-03-02T10:00:00.000Z', 'fee', 'CHF', '-2', 't1'),
    rawEntry('spot', 'r1', '2026-03-05T10:00:00.000Z', 'income', 'BTC', '0.0001'),
  ],
  balances: [
    { accountExternalId: 'spot', asset: 'CHF', amount: '498', time: '2026-03-09T00:00:00.000Z', aligned: true },
    { accountExternalId: 'spot', asset: 'BTC', amount: '0.0101', time: '2026-03-09T00:00:00.000Z', aligned: true },
  ],
  assets: [{ id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 }],
};

interface FakePriceService extends PriceService {
  calls: string[];
}

function fakePriceService(): FakePriceService {
  const calls: string[] = [];
  return {
    calls,
    async refresh(kind) {
      calls.push(kind);
      return { daily: 0, latest: 0, unpriced: [] };
    },
  };
}

interface SetupOptions {
  /** Outgoing calls; default the real fetch behind the allowlist. */
  http?: RateLimitedHttp;
  connectors?: Partial<Record<SourceKind, Connector>>;
  /** Default: a fresh key. null = WV_MASTER_KEY_FILE not set. */
  masterKey?: MasterKey | null;
  demo?: boolean;
  now?: string;
}

export function setup(options: SetupOptions = {}) {
  const db = memoryDb();
  const clock = { now: options.now ?? '2026-03-10T12:00:00.000Z' };
  const env = { WV_DATA_DIR: TEST_DATA_DIR, ...(options.demo ? { WV_DEMO: '1' } : {}) };
  const config = { ...loadConfig(env), webDir: join(tmpdir(), 'wv-no-web'), now: () => new Date(clock.now) };
  const connectors: Record<SourceKind, Connector> = {
    kraken: fakeConnector('kraken', EXCHANGE_DATA),
    revolutx: fakeConnector('revolutx', { accounts: [], balances: [], entries: [] }),
    onekey: fakeConnector('onekey', { accounts: [], balances: [], entries: [] }),
    revolut: fakeConnector('revolut', { accounts: [], balances: [], entries: [] }),
    finanzeninvest: fakeConnector('finanzeninvest', { accounts: [], balances: [], entries: [] }),
    raiffeisen: fakeConnector('raiffeisen', { accounts: [], balances: [], entries: [] }),
    ...options.connectors,
  };
  const prices = fakePriceService();
  const http = options.http ?? createHttp({ allowedHosts: config.allowedHosts, plainHttpHosts: config.plainHttpHosts });
  const masterKey = options.masterKey === undefined ? generateMasterKey() : options.masterKey;
  const sync = createSyncService({ db, config, connectors, prices, http, masterKey, log: silentLog });
  return { db, config, clock, connectors, prices, http, masterKey, sync };
}

/** Inserts a source directly (secrets sealed with the setup's master key). */
export function addSource(context: ReturnType<typeof setup>, kind: SourceKind, id = `src-${kind}`, secrets: Record<string, string> = {}) {
  const secretEnc = Object.keys(secrets).length ? sealSecrets(context.masterKey!, id, secrets) : null;
  insertSource(context.db, { id, kind, name: TEMPLATES[kind].displayName, config: {}, secretEnc, enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
  return id;
}

/** CHF prices: BTC 49k on 2026-03-01 rising 1k per day (the buy on 03-02 at 50k matches its CHF leg), USD 0.9 CHF; latest BTC 60k, USD 0.8. */
export function addPrices(db: ReturnType<typeof setup>['db'], until = '2026-03-09', latestTime = '2026-03-10T11:00:00.000Z') {
  const days: string[] = [];
  for (let day = Date.parse('2026-03-01'); day <= Date.parse(until); day += 86_400_000) days.push(new Date(day).toISOString().slice(0, 10));
  insertMissingAssets(db, EXCHANGE_DATA.assets!);
  upsertDailyPrices(db, [
    ...days.map((day, index) => ({ assetId: 'BTC', day, chf: 49_000 + index * 1000, provider: 'test' })),
    ...days.map((day) => ({ assetId: 'USD', day, chf: 0.9, provider: 'test' })),
  ]);
  upsertLatestPrices(db, [
    { assetId: 'BTC', chf: 60_000, time: latestTime, provider: 'test' },
    { assetId: 'USD', chf: 0.8, time: latestTime, provider: 'test' },
  ]);
}

/** The full server on the setup's database; `inject` sends a valid session. */
export async function testServer(options: SetupOptions = {}) {
  const context = setup(options);
  return { ...context, ...(await createTestServer(context)) };
}
