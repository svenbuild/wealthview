// The first page after new daily prices: the recompute has read them, so the page does not read them all again.
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDays, type AssetsResponse } from '@wealthview/shared';
import type { Db } from '../../db/db';
import { HISTORY_MARK, listLatestPrices, upsertDailyPrices } from '../../db/repo/prices';
import { seedDemo } from '../../demo/seed';
import { dayOf } from '../../prices/util';
import { recomputeAll } from '../../sync/recompute';
import { createTestServer } from '../../testServer';

const statement = Object.getPrototypeOf(new Database(':memory:').prepare('SELECT 1')) as Database.Statement;

/** Lists the reads of whole price rows (listDailyPrices); `refuse` makes those that contain it fail. */
function watchPriceReads(refuse?: string): string[] {
  const reads: string[] = [];
  const all = statement.all;
  vi.spyOn(statement, 'all').mockImplementation(function (this: Database.Statement, ...values: unknown[]) {
    if (this.source.includes('chf, provider FROM price_daily')) {
      reads.push(this.source);
      if (refuse && this.source.includes(refuse)) throw new Error('disk I/O error');
    }
    return all.apply(this, values);
  });
  return reads;
}

afterEach(() => vi.restoreAllMocks());

async function demo() {
  const server = await createTestServer();
  await seedDemo(server.db);
  const today = dayOf(server.config.now());
  // Market history before the first price: the pages read it, the valuation does not.
  const first = server.db.prepare('SELECT MIN(day) FROM price_daily').pluck().get() as string;
  upsertDailyPrices(server.db, [1, 2, 3].map((back) => ({ assetId: 'BTC', day: addDays(first, -back), chf: 5000 + back, provider: `test${HISTORY_MARK}` })));
  recomputeAll(server.db, today);
  const get = async <T>(url: string) => (await server.inject({ method: 'GET', url })).json() as T;
  return { db: server.db, today, get };
}

/** New closes of yesterday, `factor` times the latest prices. */
const newCloses = (db: Db, today: string, factor: number) =>
  upsertDailyPrices(db, listLatestPrices(db).map(({ assetId, chf }) => ({ assetId, day: addDays(today, -1), chf: chf * factor, provider: 'test' })));

const PAGES = ['CHF', 'USD'].flatMap((currency) => [`/api/overview?range=ALL&currency=${currency}`, `/api/assets?currency=${currency}`]);

describe('the first page after new daily prices', () => {
  it('reads no large price list, nor do more recomputes, and shows what a fresh server shows', async () => {
    const { db, today, get } = await demo();
    newCloses(db, today, 1.1);
    recomputeAll(db, today);
    const reads = watchPriceReads();
    const answers: unknown[] = [];
    for (const url of PAGES) answers.push(await get(url));
    for (let run = 0; run < 200; run++) recomputeAll(db, today);
    expect(reads).toEqual([]);
    const other = new Database(db.serialize());
    const fresh = await createTestServer({ db: other });
    for (const [index, url] of PAGES.entries()) expect(answers[index], url).toEqual((await fresh.inject({ method: 'GET', url })).json());
    other.close();
  }, 30_000);

  it('shows prices no recompute has seen yet', async () => {
    const { db, today, get } = await demo();
    const btcChange = async () => (await get<AssetsResponse>('/api/assets?currency=CHF')).rows.find((row) => row.assetId === 'BTC')!.change24h;
    newCloses(db, today, 1.1);
    recomputeAll(db, today);
    expect(await btcChange()).toBeCloseTo(1 / 1.1 - 1);
    newCloses(db, today, 2);
    expect(await btcChange()).toBeCloseTo(1 / 2 - 1);
  });

  it('is no reason for a recompute to fail', async () => {
    const { db, today } = await demo();
    newCloses(db, today, 1.1);
    const reads = watchPriceReads('provider LIKE');
    expect(() => recomputeAll(db, today)).not.toThrow();
    expect(reads.at(-1)).toContain('provider LIKE');
  });
});
