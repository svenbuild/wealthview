// Runs inside a child process of compare.mjs, bundled with the server code of one version: builds made-up portfolios,
// goes through the same changes on each and prints a digest of every answer and of the stored engine tables after each
// step. Two versions that print the same lines gave the same numbers to the last digit.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { openDatabase, runMigrations } from '@tree/server/src/db/db';
import { deleteSource, setSourceHidden } from '@tree/server/src/db/repo/sources';
import { setAssetSettings } from '@tree/server/src/db/repo/assets';
import { listLatestPrices, upsertDailyPrices, upsertLatestPrices } from '@tree/server/src/db/repo/prices';
import { upsertEntries } from '@tree/server/src/db/repo/entries';
import { createTestServer, silentLog } from '@tree/server/src/testServer';
import { createSyncService } from '@tree/server/src/sync/index';
import { createHttp } from '@tree/server/src/http/index';
import { connectorRegistry } from '@tree/server/src/connectors/index';
import { createFakeConnector } from '@tree/server/src/connectors/fake/index';
import { loadConfig } from '@tree/server/src/config';
import { makeDepot, randomFrom, writeDepot } from './depot.mjs';

const [first, count, dumpFile] = process.argv.slice(2);
// New ids are random and carry the time: the same ones in every version. Accounts draw from a sequence of their own: up
// to 1.0.24 one was drawn (and thrown away) for every known account of a sync.
let idBytes = randomFrom(1);
let accountBytes = randomFrom(2);
globalThis.crypto.getRandomValues = (array) => {
  const next = new Error().stack.includes('upsertAccount') ? accountBytes : idBytes;
  for (let index = 0; index < array.length; index++) array[index] = Math.floor(next() * 256);
  return array;
};
Date.now = () => Date.parse('2026-11-21T06:00:00.000Z');
const lines = [];
const dump = [];
const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Every row of the engine tables as the pages read them; the ids of realized events are only their order. */
const TABLES = [
  'SELECT * FROM daily_position ORDER BY currency, day, account_id, asset_id',
  'SELECT * FROM daily_flow ORDER BY currency, entry_id, kind',
  'SELECT currency, entry_group, time, account_id, asset_id, quantity, proceeds, cost, pnl FROM realized_event ORDER BY currency, time, id',
  'SELECT * FROM engine_meta ORDER BY currency, key',
];

function pages(random, accounts, coins) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const range = pick(['1W', '1M', '3M', 'YTD', '1Y', '3Y', 'ALL']);
  const currency = pick(['CHF', 'USD']);
  const mixed = pick(['CHF', 'USD']);
  const query = `range=${range}&currency=${currency}&priceCurrency=${mixed}`;
  return [
    ...['overview', 'investments', 'money', 'assets'].map((page) => `/api/${page}?${query}`),
    `/api/overview?range=ALL&currency=${currency === 'CHF' ? 'USD' : 'CHF'}`,
    `/api/investments?range=custom&from=2026-09-01&to=2026-10-15&currency=${currency}`,
    `/api/assets/${pick(coins)}?${query}`,
    `/api/assets/${pick(coins)}?range=ALL&currency=${currency}`,
    `/api/transactions?limit=40&offset=${Math.floor(random() * 200)}&currency=${currency}`,
    `/api/transactions?kind=${pick(['trade', 'transfer_in', 'transfer_out', 'deposit', 'income', 'fee'])}&limit=30&currency=${currency}`,
    `/api/transactions?account=${pick(accounts)}&asset=${pick(coins)}&from=2026-01-01`,
    `/api/transactions?q=${pick(['BTC', 'tx:', 'g1', 'EVM'])}&source=S-KRAKEN&offset=5&limit=20`,
    `/api/transactions/export.csv?currency=${currency}`,
    `/api/transfers/review?currency=${currency}`,
    '/api/reconciliation',
    '/api/sources',
    '/api/settings',
    '/api/tax/2025',
    '/api/tax/2025/transactions.csv',
    `/api/tax/${pick([2024, 2025])}`,
    ...(random() < 0.2 ? ['/api/tax/2025/report.pdf'] : []),
  ];
}

for (let seed = Number(first); seed < Number(first) + Number(count); seed++) {
  const random = randomFrom(seed * 7919);
  idBytes = randomFrom(seed);
  accountBytes = randomFrom(seed + 1_000_000);
  const depot = makeDepot({ seed, days: (60 + Math.floor(random() * 700)) * (seed % 7 === 0 ? 2 : 1), coins: 3 + Math.floor(random() * 12), tradesPerDay: random() * 1.5, rewardCoins: Math.floor(random() * 3), history: seed % 4 === 0, odd: seed % 5 !== 0 });
  const db = openDatabase(':memory:');
  runMigrations(db);
  writeDepot(db, depot);
  const clock = { now: '2026-11-21T06:00:00.000Z' };
  const config = { ...loadConfig({ WV_DATA_DIR: '.', WV_DEMO: '1' }), webDir: '-', now: () => new Date(clock.now) };
  const http = createHttp({ allowedHosts: [], plainHttpHosts: [] });
  const prices = { refresh: async () => ({ daily: 0, latest: 0, unpriced: [] }) };
  const connectors = { ...connectorRegistry(true) };
  const sync = createSyncService({ db, config, connectors, prices, http, masterKey: null, log: { ...silentLog, error: (message, data) => lines.push(`error ${message} ${JSON.stringify(data)}`) } });
  const { inject } = await createTestServer({ db, config, http, prices, connectors, sync });
  const accounts = depot.accounts.map((account) => account.id);
  const coins = depot.assets.map((asset) => asset.id);

  const record = (name, text) => {
    lines.push(`${seed} ${name} ${digest(text)}`);
    if (dumpFile) dump.push(`${seed} ${name}\n${text}`);
  };
  const look = async (step) => {
    for (const url of pages(random, accounts, coins)) {
      const answer = await inject({ method: 'GET', url });
      record(`${step} ${url} ${answer.statusCode}`, answer.body);
    }
    if (!step.endsWith('(before the recompute)')) TABLES.forEach((sql, index) => record(`${step} table ${index}`, JSON.stringify(db.prepare(sql).all())));
  };
  const anyEntry = () => depot.entries[Math.floor(random() * depot.entries.length)];
  const send = async (method, url, payload) => {
    const answer = await inject({ method, url, payload });
    record(`${method} ${url} ${answer.statusCode}`, answer.body);
  };

  await look('empty tables (before the recompute)');
  await sync.recompute();
  await look('first run');
  const steps = {
    async quotes() {
      upsertLatestPrices(db, listLatestPrices(db).map((row) => ({ ...row, chf: Number((row.chf * (0.97 + random() * 0.06)).toPrecision(9)), time: '2026-11-21T05:59:00.000Z' })));
      await look('new quotes (before the recompute)');
      await sync.recompute();
    },
    async override() {
      const entry = anyEntry();
      await send('PUT', `/api/entries/${entry.id}/override`, { kindOverride: random() < 0.4 ? 'income' : null, chfValueOverride: random() < 0.6 ? Math.round(random() * 90_000) / 100 : null, ignored: random() < 0.25 });
    },
    async noOverride() {
      const row = db.prepare('SELECT entry_id AS id FROM entry_override ORDER BY entry_id LIMIT 1').get();
      if (row) await send('DELETE', `/api/entries/${row.id}/override`, {});
    },
    async sourceSync() {
      // A real sync run of one source: its accounts, balances and last days again, with new entries and a changed one.
      const own = depot.entries.filter((entry) => entry.accountId === 'A-KRAKEN').slice(-25);
      const raw = (entry, change = {}) => ({ accountExternalId: 'A-KRAKEN', externalId: entry.externalId, time: entry.time, groupId: entry.groupId, kind: entry.kind, asset: entry.assetId, amount: entry.amount, txHash: entry.txHash ?? undefined, quoteChf: entry.quoteChf ?? undefined, raw: {}, ...change });
      connectors.kraken = createFakeConnector(connectorRegistry(false).kraken, {
        accounts: [{ externalId: 'A-KRAKEN', name: random() < 0.5 ? 'Kraken' : 'Kraken Spot', type: 'exchange', chain: null, historyComplete: random() < 0.8 }],
        balances: depot.snapshots.filter((row) => row.accountId === 'A-KRAKEN').map((row) => ({ accountExternalId: 'A-KRAKEN', asset: row.assetId, amount: row.amount, time: row.time, aligned: true })),
        entries: [...own.map((entry, index) => raw(entry, index === 3 ? { amount: `${entry.amount}5` } : {})), raw(own[0], { externalId: 'sync1', groupId: 'sync1', time: '2026-11-20T09:00:00.000Z', kind: 'deposit', asset: 'CHF', amount: '250' })],
      });
      for (let run = 0; run < 2; run++) {
        lines.push(JSON.stringify(await sync.syncNow('S-KRAKEN')));
        await sync.idle();
        await look(`sync run ${run}`);
      }
    },
    async manual() {
      await send('POST', '/api/manual', { localTime: `2026-0${1 + Math.floor(random() * 9)}-11T10:00`, kind: random() < 0.5 ? 'deposit' : 'buy', account: { id: 'A-KRAKEN' }, asset: { id: 'BTC' }, quantity: '0.125', chfValue: 7000.55, note: null });
      const id = db.prepare("SELECT substr(group_id, 8) FROM entry WHERE group_id LIKE 'manual:%' ORDER BY id LIMIT 1").pluck().get();
      if (id && random() < 0.5) {
        await look('manual entry added');
        await send('DELETE', `/api/manual/${id}`, {});
      }
    },
    async link() {
      const outs = depot.entries.filter((entry) => entry.kind === 'withdrawal');
      const out = outs[Math.floor(random() * outs.length)];
      const into = out && depot.entries.find((entry) => entry.kind === 'deposit' && entry.assetId === out.assetId && entry.accountId !== out.accountId && entry.time >= out.time);
      if (into) await send('PUT', '/api/transfers/links', { outEntryId: out.id, inEntryId: into.id, state: random() < 0.5 ? 'confirmed' : 'rejected' });
    },
    async synced() {
      // A sync brings a changed old entry and new ones, also of earlier days.
      const old = anyEntry();
      const raw = (entry, externalId, amount, time) => ({ accountExternalId: entry.accountId, externalId, time, groupId: entry.groupId.split(':').pop(), kind: entry.kind, asset: entry.assetId, amount, raw: {} });
      upsertEntries(db, old.accountId, [raw(old, old.externalId, `${old.amount}1`, old.time)]);
      upsertEntries(db, 'A-KRAKEN', [
        { accountExternalId: 'A-KRAKEN', externalId: `new${seed}`, time: '2026-11-20T12:00:00.000Z', groupId: `new${seed}`, kind: 'deposit', asset: 'BTC', amount: '0.5', raw: {} },
        { accountExternalId: 'A-KRAKEN', externalId: `late${seed}`, time: '2026-10-02T12:00:00.000Z', groupId: `late${seed}`, kind: 'income', asset: 'ETH', amount: '0.25', raw: {} },
      ]);
      await look('synced (before the recompute)');
      await sync.recompute();
    },
    async priceDays() {
      upsertDailyPrices(db, [
        { assetId: 'BTC', day: '2026-10-01', chf: 70_000 + Math.round(random() * 9000), provider: 'binance-usd' },
        { assetId: 'USD', day: '2026-11-19', chf: 0.81, provider: 'ecb' },
        { assetId: 'ETH', day: '2020-05-01', chf: 180.5, provider: 'binance-usd:history' },
      ]);
      await look('price days (before the recompute)');
      await sync.recompute();
    },
    async nextDay() {
      const today = clock.now.slice(0, 10);
      clock.now = new Date(Date.parse(clock.now) + 86_400_000 * (1 + Math.floor(random() * 3))).toISOString();
      await look('next day (before the recompute)');
      upsertDailyPrices(db, listLatestPrices(db).map((row) => ({ assetId: row.assetId, day: today, chf: row.chf, provider: 'binance-usd' })));
      await sync.recompute();
    },
    async hideAsset() {
      setAssetSettings(db, coins[Math.floor(random() * coins.length)], { hidden: random() < 0.6 });
      await look('asset hidden or shown (before the recompute)');
      await sync.recompute();
    },
    async hideSource() {
      setSourceHidden(db, 'S-REVOLUT-2', random() < 0.6);
      await sync.recompute();
    },
    async removeSource() {
      deleteSource(db, 'S-ONEKEY-2');
      await look('source removed (before the recompute)');
      await sync.recompute();
    },
  };
  const order = Object.keys(steps).filter((name) => name !== 'removeSource').sort(() => random() - 0.5).slice(0, 5);
  for (const name of [...order, ...(seed % 3 === 0 ? ['removeSource'] : []), 'override']) {
    await steps[name]();
    await look(name);
  }
  db.close();
}
if (dumpFile) writeFileSync(dumpFile, dump.join('\n'));
process.stdout.write(`${JSON.stringify(lines)}\n`);
process.exit(0);
