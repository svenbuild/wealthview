// One value per trade: the bookings, the trade volume and the tax statement agree.
import { describe, expect, it } from 'vitest';
import type { RawEntry } from '@wealthview/shared';
import { tradeVolume } from '../api/routes/testing';
import { upsertAccount } from '../db/repo/accounts';
import { insertMissingAssets } from '../db/repo/assets';
import { allEntries, setOverride, upsertEntries } from '../db/repo/entries';
import { upsertDailyPrices } from '../db/repo/prices';
import { insertSource } from '../db/repo/sources';
import { coin, fiat } from '../prices/testSupport';
import { recomputeAll } from '../sync/recompute';
import { buildTaxReport } from '../tax/report';
import { createTestServer } from '../testServer';

/** One account with 10 XXX, then the legs of one trade; neither XXX nor YYY has a price. */
async function worth(legs: [asset: string, amount: string, kind?: RawEntry['kind'], quoteChf?: number, time?: string][], change: { value?: number; ignore?: string } = {}) {
  const server = await createTestServer();
  const { db } = server;
  insertSource(db, { id: 'src', kind: 'kraken', name: 'Kraken', config: {}, secretEnc: null, syncIntervalMin: 60, enabled: true, createdAt: '2025-01-01T00:00:00.000Z' });
  insertMissingAssets(db, [fiat('CHF'), coin('BTC'), coin('XXX'), coin('YYY')]);
  const account = upsertAccount(db, 'src', { externalId: 'spot', name: 'Spot', type: 'exchange', chain: null, historyComplete: true });
  const entry = (id: string, groupId: string, asset: string, amount: string, kind: RawEntry['kind'], quoteChf?: number, time = '2025-03-05T10:00:00.000Z'): RawEntry => ({
    accountExternalId: 'spot',
    externalId: id,
    time,
    groupId,
    kind,
    asset,
    amount,
    ...(quoteChf === undefined ? {} : { quoteChf }),
    raw: {},
  });
  upsertEntries(db, account.id, [entry('d', 'before', 'XXX', '10', 'deposit', undefined, '2025-03-01T10:00:00.000Z'), ...legs.map(([asset, amount, kind = 'trade', quote, time], index) => entry(`t${index}`, 'trade', asset, amount, kind, quote, time))]);
  // BTC: 800 on the 4th, 1000 on the 5th, so the day of a trade shows in its value.
  upsertDailyPrices(db, [['2025-03-04', 800], ['2025-03-05', 1000]].map(([day, chf]) => ({ assetId: 'BTC', day: day as string, chf: chf as number, provider: 'binance-usd' })));
  const override = (asset: string, set: { chfValueOverride?: number; ignored?: boolean }) => {
    const id = allEntries(db).find((item) => item.assetId === asset && item.groupId.endsWith('trade') && (asset !== 'XXX' || item.amount.startsWith('-')))!.id;
    setOverride(db, { entryId: id, kindOverride: null, chfValueOverride: null, ignored: false, ...set });
  };
  if (change.value !== undefined) override('XXX', { chfValueOverride: change.value });
  if (change.ignore) override(change.ignore, { ignored: true });
  recomputeAll(db, '2025-03-10');
  const { proceeds } = db.prepare("SELECT SUM(proceeds) AS proceeds FROM realized_event WHERE currency = 'CHF' AND asset_id = 'XXX'").get() as { proceeds: number };
  const report = buildTaxReport(db, 2025, new Date('2026-02-01'), null);
  const tax = new Set(report.providers.flatMap((provider) => provider.entries).filter((line) => line.kind === 'trade' && !line.ignored && Number(line.quantity) !== 0).map((line) => line.transactionValueChf));
  return { booked: proceeds, volume: tradeVolume(db, server.config.now()), tax: [...tax].sort((a, b) => (b ?? 0) - (a ?? 0)) };
}

describe('the value of a trade', () => {
  it('is the cash alone when an unpriced coin was swapped for cash and another unpriced coin', async () => {
    expect(await worth([['XXX', '-10'], ['CHF', '100'], ['YYY', '5']])).toEqual({ booked: 100, volume: 100, tax: [100] });
  });

  it('is unknown when nothing has a price', async () => {
    expect(await worth([['XXX', '-10'], ['YYY', '5']])).toEqual({ booked: 0, volume: 0, tax: [null] });
  });

  it('is the value the user gave, before a quote and the cash', async () => {
    expect(await worth([['XXX', '-10', 'trade', 90], ['CHF', '100']], { value: 80 })).toEqual({ booked: 80, volume: 80, tax: [80] });
    expect(await worth([['XXX', '-10', 'trade', 90], ['CHF', '100']])).toEqual({ booked: 90, volume: 90, tax: [90] });
  });

  it('does not take the quote of a leg that is no part of the trade', async () => {
    expect(await worth([['XXX', '-10'], ['CHF', '100'], ['YYY', '1', 'income', 7]])).toEqual({ booked: 100, volume: 100, tax: [100] });
  });

  it('is the one of the day of its first leg, also over midnight and after an earlier income in the group', async () => {
    const night: [string, string, RawEntry['kind'], undefined, string][] = [['XXX', '-10', 'trade', undefined, '2025-03-04T23:59:59.000Z'], ['BTC', '1', 'trade', undefined, '2025-03-05T00:00:01.000Z']];
    expect(await worth(night)).toEqual({ booked: 800, volume: 800, tax: [800] });
    expect(await worth([['YYY', '1', 'income', undefined, '2025-03-03T10:00:00.000Z'], ...night])).toEqual({ booked: 800, volume: 800, tax: [800] });
  });

  it('is not the value of the fee when one side is ignored, and legs of 0 count for nothing', async () => {
    const legs: Parameters<typeof worth>[0] = [['XXX', '-10'], ['BTC', '1'], ['CHF', '-2', 'fee', 2]];
    expect(await worth(legs, { ignore: 'XXX' })).toMatchObject({ volume: 1000, tax: [1000] });
    // Nothing given any more: each leg that is left is booked on its own.
    expect(await worth([['XXX', '-10'], ['BTC', '1'], ['CHF', '100'], ['YYY', '5', 'trade', 40]], { ignore: 'XXX' })).toMatchObject({ volume: 1140, tax: [1000, 100, 40] });
    // With the price of its own day; one without a price leaves the others as they are.
    const night: Parameters<typeof worth>[0] = [['XXX', '-10', 'trade', undefined, '2025-03-04T23:59:58.000Z'], ['BTC', '1', 'trade', undefined, '2025-03-04T23:59:59.000Z'], ['BTC', '2', 'trade', undefined, '2025-03-05T00:00:01.000Z'], ['YYY', '5', 'trade', undefined, '2025-03-05T00:00:01.000Z']];
    expect(await worth(night, { ignore: 'XXX' })).toMatchObject({ volume: 2800, tax: [2000, 800, null] });
    expect(await worth([['XXX', '-10'], ['BTC', '1'], ['YYY', '0', 'trade', 50]])).toEqual({ booked: 1000, volume: 1000, tax: [1000] });
  });
});
