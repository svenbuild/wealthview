// Runs inside one child process of run.mjs, bundled with the server code of the tree under test ("@tree/..."). The
// real Fastify server answers through inject(): session check, handlers, JSON and packing included, no network at all
// (demo mode with fake connectors). Prints its samples as one JSON line.
import { copyFileSync, rmSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { openDatabase, runMigrations } from '@tree/server/src/db/db';
import { upsertLatestPrices, listLatestPrices } from '@tree/server/src/db/repo/prices';
import { createTestServer, silentLog } from '@tree/server/src/testServer';
import { createSyncService } from '@tree/server/src/sync/index';
import { createHttp } from '@tree/server/src/http/index';
import { connectorRegistry } from '@tree/server/src/connectors/index';
import { loadConfig } from '@tree/server/src/config';
import { runNightlyBackup } from '@tree/server/src/backup/index';
import { createFakeConnector } from '@tree/server/src/connectors/fake/index';
import { insertSnapshots } from '@tree/server/src/db/repo/snapshots';
import { insertSource } from '@tree/server/src/db/repo/sources';
import { upsertDailyPrices } from '@tree/server/src/db/repo/prices';
import { insertMissingAssets } from '@tree/server/src/db/repo/assets';
import { importKurslisteZip } from '@tree/server/src/tax/kursliste';
import { DEPOTS, makeDepot, writeDepot } from './depot.mjs';
import { makeKurslisteZip } from './kursliste.mjs';

const [scenario, dbPath, workPath, repeats, warmups, size] = process.argv.slice(2);
const samples = {};
const facts = {};
const note = (name, ms) => (samples[name] ??= []).push(ms);
const timed = async (name, work, keep = true) => {
  const started = performance.now();
  const result = await work();
  if (keep) note(name, performance.now() - started);
  return result;
};

const ok = (answer) => {
  if (answer.statusCode !== 200) throw new Error(`HTTP ${answer.statusCode} ${answer.body}`);
};
/** The time of an hourly sync of the made-up year. */
const at = (hour) => new Date(Date.parse('2025-11-21T06:30:00Z') + hour * 3_600_000).toISOString();

/**
 * The server on a copy of the prepared database (or on an empty one), with a sync service whose price service does
 * nothing (no network).
 */
async function open({ empty = false, connectors = connectorRegistry(true) } = {}) {
  // The journal of the run before must not sit next to the fresh copy.
  for (const suffix of ['', '-wal', '-shm']) rmSync(workPath + suffix, { force: true });
  if (!empty) copyFileSync(dbPath, workPath);
  const db = openDatabase(workPath);
  if (empty) runMigrations(db);
  const config = { ...loadConfig({ WV_DATA_DIR: '.', WV_DEMO: '1' }), webDir: '-' };
  const http = createHttp({ allowedHosts: [], plainHttpHosts: [] });
  const prices = { refresh: async () => ({ daily: 0, latest: 0, unpriced: [] }) };
  const sync = createSyncService({ db, config, connectors, prices, http, masterKey: null, log: silentLog });
  const server = await createTestServer({ db, config, http, prices, connectors, sync });
  const get = async (url) => {
    const answer = await server.inject({ method: 'GET', url, headers: { 'accept-encoding': 'br' } });
    if (answer.statusCode !== 200) throw new Error(`${url}: HTTP ${answer.statusCode} ${answer.body}`);
    return answer;
  };
  return { ...server, sync, get };
}

/** What the server does every 15 minutes: new latest quotes. Every kept answer is old afterwards. */
function newQuotes(db, round) {
  upsertLatestPrices(db, listLatestPrices(db).map((row) => ({ ...row, chf: row.chf * (1 + (round % 7) / 10_000) })));
}

const PAGES = {
  overview: '/api/overview?range=1Y',
  assets: '/api/assets',
  assetDetail: '/api/assets/BTC?range=1Y',
  investments: '/api/investments?range=ALL',
  money: '/api/money?range=ALL',
  transactions: '/api/transactions?limit=50',
  reconciliation: '/api/reconciliation',
  transferReview: '/api/transfers/review',
};

const scenarios = {
  /** Writes the made-up portfolio and its engine tables. */
  async prepare() {
    rmSync(dbPath, { force: true });
    const db = openDatabase(dbPath);
    runMigrations(db);
    writeDepot(db, makeDepot(DEPOTS[size]));
    db.close();
    copyFileSync(dbPath, workPath);
    const server = await open();
    await server.sync.recompute();
    server.db.pragma('wal_checkpoint(TRUNCATE)');
    const count = (table) => server.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    for (const table of ['entry', 'price_daily', 'daily_position', 'daily_flow', 'realized_event']) facts[table] = count(table);
    server.db.close();
    copyFileSync(workPath, dbPath);
  },
  /**
   * A server start as in main.ts, without its scheduler (which would sync): the time since the process began, until the
   * server could listen and until the first page is answered (it waits for the recompute every start makes).
   */
  async start() {
    note('code loaded', performance.now());
    const { sync, get, app } = await open();
    await app.ready();
    note('ready to listen', performance.now());
    await sync.recompute();
    await get(PAGES.overview);
    note('first page answered', performance.now());
  },
  /** Every page as the first one after new quotes. */
  async pages() {
    const { db, get } = await open();
    for (let round = 0; round < Number(warmups) + Number(repeats); round++) {
      for (const [name, url] of Object.entries(PAGES)) {
        newQuotes(db, round);
        await timed(name, () => get(url), round >= Number(warmups));
      }
    }
  },
  /** The first page with nothing in memory yet and no recompute before it, then the same page again after new quotes. */
  async cold() {
    for (let round = 0; round < Number(repeats); round++) {
      const { db, get } = await open();
      await timed('first page, nothing in memory', () => get(PAGES.overview));
      newQuotes(db, round);
      await timed('the same page after new quotes', () => get(PAGES.overview));
      db.close();
    }
  },
  /** One visit: the overview after new quotes, then through the ranges and the other pages. */
  async visit() {
    const { db, get } = await open();
    for (let round = 0; round < Number(warmups) + Number(repeats); round++) {
      const keep = round >= Number(warmups);
      newQuotes(db, round);
      await timed('first page', () => get(PAGES.overview), keep);
      await timed('other ranges (4)', async () => {
        for (const range of ['1W', '1M', '3M', 'ALL']) await get(`/api/overview?range=${range}`);
      }, keep);
      await timed('other pages (9)', async () => {
        for (const name of ['assets', 'assetDetail', 'investments', 'money', 'transactions']) await get(PAGES[name]);
      }, keep);
    }
  },
  /** The remaining answers, each after new quotes. */
  async others() {
    const { db, get } = await open();
    const urls = {
      'filter by kind': '/api/transactions?kind=trade&limit=50',
      'search': '/api/transactions?q=BTC&limit=50',
      'an older page': '/api/transactions?offset=15000&limit=50',
      'CSV export': '/api/transactions/export.csv',
      'boot': '/api/boot',
      'sources': '/api/sources',
      'settings': '/api/settings',
      'logos': '/api/logos',
      'manual options': '/api/manual/options',
      'tax page': '/api/tax/2025',
      'tax CSV': '/api/tax/2025/transactions.csv',
      'tax PDF': '/api/tax/2025/report.pdf',
    };
    await timed('tax page, first time', () => get(urls['tax page']));
    for (let round = 0; round < Number(warmups) + Number(repeats); round++) {
      for (const [name, url] of Object.entries(urls)) {
        newQuotes(db, round);
        await timed(name, () => get(url), round >= Number(warmups));
      }
    }
  },
  /** The user corrects a transaction: the request, with the recompute it waits for (from the day of the entry on). */
  async edit() {
    const { db, inject } = await open();
    const trades = db.prepare("SELECT id FROM entry WHERE kind = 'trade' ORDER BY time DESC").all();
    const ages = { 'a new transaction': 0.01, 'one from the middle': 0.5, 'one of the oldest': 0.97 };
    for (let round = 0; round < Number(warmups) + Number(repeats); round++) {
      for (const [name, share] of Object.entries(ages)) {
        const url = `/api/entries/${trades[Math.floor(trades.length * share) + round].id}/override`;
        const work = async () => {
          ok(await inject({ method: 'PUT', url, payload: { kindOverride: null, chfValueOverride: 123.45 + round, ignored: false } }));
        };
        await timed(`correct ${name}`, work, round >= Number(warmups));
      }
    }
  },
  /**
   * A new source brings its whole history, then the hourly syncs of it: the server's own work (storing, balances,
   * recompute). The connector hands the entries over at once and there is no price work (demo mode); a real sync waits
   * for the exchange and the price sources most of the time. Every sync reads the last day again, like a real one.
   */
  async sync() {
    const depot = makeDepot(DEPOTS[size]);
    const template = connectorRegistry(false).kraken;
    const connectorWith = (entries) =>
      createFakeConnector(template, {
        accounts: depot.accounts.map((account) => ({ externalId: account.id, name: account.name, type: account.type, chain: account.chain, historyComplete: true })),
        balances: depot.snapshots.map((row) => ({ accountExternalId: row.accountId, asset: row.assetId, amount: row.amount, time: row.time, aligned: true })),
        entries: entries.map((entry) => ({ accountExternalId: entry.accountId, externalId: entry.externalId, time: entry.time, groupId: entry.groupId, kind: entry.kind, asset: entry.assetId, amount: entry.amount, txHash: entry.txHash ?? undefined, raw: JSON.parse(entry.rawJson) })),
      });
    const connectors = { ...connectorRegistry(true), kraken: connectorWith(depot.entries) };
    const { db, sync, get } = await open({ empty: true, connectors });
    insertMissingAssets(db, depot.assets);
    upsertDailyPrices(db, depot.daily);
    upsertLatestPrices(db, depot.latest);
    insertSource(db, { id: 'S', kind: 'kraken', name: 'Kraken', config: {}, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
    const run = async () => {
      const { started, message } = await sync.syncNow('S');
      if (!started) throw new Error(message);
      await sync.idle();
    };
    await timed('first sync of a source', run);
    let entries = depot.entries;
    for (let round = 0; round < Number(warmups) + Number(repeats); round++) {
      const keep = round >= Number(warmups);
      await timed('hourly sync, nothing new', run, keep);
      const last = entries.findLast((entry) => entry.kind === 'deposit');
      entries = [...entries, { ...last, externalId: `new${round}`, groupId: `new${round}`, time: `2026-11-21T05:${10 + round}:00.000Z`, txHash: null, amount: '100' }];
      connectors.kraken = connectorWith(entries);
      await timed('hourly sync, one new entry', run, keep);
      await timed('first page after it', () => get(PAGES.overview), keep);
    }
  },
  /** The user loads the ESTV Kursliste of a year (without the download): a made-up file of the real one's size. */
  async kursliste() {
    const { db } = await open({ empty: true });
    const { zip, xmlBytes } = await makeKurslisteZip(2025);
    Object.assign(facts, { zipMb: Math.round(zip.length / 1e6), xmlMb: Math.round(xmlBytes / 1e6) });
    for (let round = 0; round < Number(repeats); round++) await timed('load the Kursliste', () => importKurslisteZip(db, 2025, zip, 'test', new Date()));
  },
  /**
   * The same portfolio after a year on a running server: every sync has stored a balance of each account and coin (hourly
   * for exchanges, every six hours for wallets). Each differs from the one before, as the same one again adds
   * no row. A sync adds the next ones, then the user opens two pages.
   */
  async yearOfSyncs() {
    const { db, get } = await open();
    const latest = db.prepare('SELECT account_id AS accountId, asset_id AS assetId, amount FROM balance_snapshot ORDER BY account_id, asset_id').all();
    const report = (hour) => latest.filter((row) => row.accountId.startsWith('A-') || hour % 6 === 0).map((row) => ({ ...row, time: at(hour), aligned: true }));
    db.transaction(() => {
      for (let hour = 0; hour < 8760; hour++) insertSnapshots(db, report(hour).map((row) => ({ ...row, amount: String(hour) })));
    })();
    facts.balance_snapshot = db.prepare('SELECT COUNT(*) FROM balance_snapshot').pluck().get();
    for (let round = 0; round < Number(warmups) + Number(repeats); round++) {
      insertSnapshots(db, report(8766 + round * 6));
      newQuotes(db, round);
      await timed('overview after a sync', () => get(PAGES.overview), round >= Number(warmups));
      newQuotes(db, round + 1);
      await timed('reconciliation', () => get(PAGES.reconciliation), round >= Number(warmups));
    }
  },
  /**
   * The nightly backup after a year of syncs that all found other balances (also after every restart later in the day):
   * how long the server answers nobody meanwhile, and how long the backup takes in all.
   */
  async backup() {
    const { db } = await open();
    const rows = db.prepare('SELECT account_id AS accountId, asset_id AS assetId, amount FROM balance_snapshot').all();
    db.transaction(() => {
      for (let hour = 0; hour < 8760; hour++) insertSnapshots(db, rows.map((row) => ({ ...row, amount: String(hour), time: at(hour), aligned: true })));
    })();
    facts.databaseMb = Math.round((db.pragma('page_count', { simple: true }) * db.pragma('page_size', { simple: true })) / 1e6);
    const config = { ...loadConfig({ WV_DATA_DIR: `${workPath}-data` }) };
    for (let round = 0; round < Number(repeats); round++) {
      let last = performance.now();
      let longest = 0;
      const tick = () => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      };
      const timer = setInterval(tick, 1);
      const started = performance.now();
      await runNightlyBackup(db, config, new Date('2026-11-21T02:00:00Z'));
      await new Promise((resolve) => setTimeout(resolve, 5));
      tick();
      clearInterval(timer);
      note('longest time without an answer', longest);
      note('backup in all', performance.now() - started);
    }
    db.close();
    rmSync(`${workPath}-data`, { recursive: true, force: true });
  },
  /** The user removes a source with a few years of entries: the request, with the recompute it waits for. */
  async remove() {
    for (let round = 0; round < Number(repeats); round++) {
      const { db, inject, sync } = await open();
      facts.removedEntries = db.prepare("SELECT COUNT(*) FROM entry JOIN account ON account.id = entry.account_id WHERE source_id = 'S-ONEKEY-2'").pluck().get();
      // As on a running server: something was computed before.
      await sync.recompute();
      await timed('remove a source', async () => {
        ok(await inject({ method: 'DELETE', url: '/api/sources/S-ONEKEY-2', payload: {} }));
      });
      db.close();
    }
  },
  /** The user hides a coin or a whole source and shows it again: nearly every day of the history changes. */
  async hide() {
    const { inject } = await open();
    const send = async (url, hidden) => {
      ok(await inject({ method: 'PUT', url, payload: { hidden } }));
    };
    for (let round = 0; round < Number(warmups) + Number(repeats); round++) {
      const keep = round >= Number(warmups);
      await timed('hide a coin', () => send('/api/settings/assets/SOL', true), keep);
      await timed('show it again', () => send('/api/settings/assets/SOL', false), keep);
      await timed('hide a source', () => send('/api/settings/sources/S-REVOLUT-2', true), keep);
      await timed('show it again (source)', () => send('/api/settings/sources/S-REVOLUT-2', false), keep);
    }
  },
  /** The recompute alone when nothing changed since the last one; the first one of the process has nothing in memory. */
  async recompute() {
    const { sync } = await open();
    await timed('the first one after a server start', () => sync.recompute());
    for (let round = 0; round < Number(warmups) + Number(repeats); round++) {
      await timed('nothing changed', () => sync.recompute(), round >= Number(warmups));
    }
  },
};

await scenarios[scenario]();
facts.peakMb = Math.round(process.resourceUsage().maxRSS / 1024);
// What the server holds on to between requests (run.mjs starts it with --expose-gc).
globalThis.gc?.();
facts.heapMb = Math.round(process.memoryUsage().heapUsed / 1048576);
process.stdout.write(`${JSON.stringify({ samples, facts })}\n`);
process.exit(0);
