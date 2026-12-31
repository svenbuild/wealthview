import { describe, expect, it } from 'vitest';
import type { RawEntry } from '@wealthview/shared';
import { setBackfillComplete, upsertAccount } from '../db/repo/accounts';
import { insertMissingAssets } from '../db/repo/assets';
import { deleteOverride, setOverride, upsertEntries } from '../db/repo/entries';
import { upsertDailyPrices } from '../db/repo/prices';
import { insertSnapshots } from '../db/repo/snapshots';
import { insertSource } from '../db/repo/sources';
import { memoryDb } from '../db/testing';
import { recomputeAll } from '../sync/recompute';
import { buildBankList } from './bankList';
import { importKurslisteZip, readKursliste } from './kursliste';
import { buildTaxReport } from './report';
import { sampleZip } from './testing';

const NOW = new Date('2026-01-10T12:00:00Z');
const WORLD = 'ISIN:XX0000000003';
const OPEN = 'ISIN:XX0000000004';
const UNKNOWN = 'ISIN:XX0000000009';

/** A bank account with interest, and a depot with three funds and euros on its clearing account. */
function bankDb() {
  const db = memoryDb();
  const accounts = (['raiffeisen', 'finanzeninvest'] as const).map((kind) => {
    insertSource(db, { id: kind, kind, name: kind === 'raiffeisen' ? 'Raiffeisen' : 'Broker', config: {}, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2025-01-01T00:00:00.000Z' });
    const account = upsertAccount(db, kind, { externalId: 'one', name: kind === 'raiffeisen' ? 'Sparkonto Muster' : 'Depot', type: kind === 'raiffeisen' ? 'bank' : 'depot', chain: null, historyComplete: true });
    setBackfillComplete(db, account.id, true);
    return account;
  });
  insertMissingAssets(db, [
    { id: 'CHF', symbol: 'CHF', name: 'Swiss Franc', kind: 'fiat', decimals: 2 },
    { id: 'EUR', symbol: 'EUR', name: 'Euro', kind: 'fiat', decimals: 2 },
    ...[WORLD, OPEN, UNKNOWN].map((id) => ({ id, symbol: id.slice(-1), name: `Fund ${id.slice(-1)}`, kind: 'fund' as const, decimals: 3 })),
  ]);
  const entry = (externalId: string, time: string, kind: RawEntry['kind'], asset: string, amount: string, ofAsset?: string): RawEntry => ({ accountExternalId: 'one', externalId, time, groupId: externalId, kind, asset, amount, ofAsset, raw: null });
  upsertEntries(db, accounts[0]!.id, [
    entry('start', '2025-01-05T00:00:00.000Z', 'deposit', 'CHF', '1000'),
    entry('interest', '2025-12-31T00:00:00.000Z', 'income', 'CHF', '2.5'),
    // 1 January in Swiss time.
    entry('later', '2025-12-31T23:30:00.000Z', 'deposit', 'CHF', '500'),
  ]);
  upsertEntries(db, accounts[1]!.id, [
    entry('world', '2025-02-01T12:00:00.000Z', 'deposit', WORLD, '10'),
    // After the income of 30 June.
    entry('world2', '2025-07-01T12:00:00.000Z', 'deposit', WORLD, '2'),
    entry('open', '2025-02-01T12:00:00.000Z', 'deposit', OPEN, '3'),
    entry('unknown', '2025-02-01T12:00:00.000Z', 'deposit', UNKNOWN, '4'),
    entry('dividend', '2025-05-01T12:00:00.000Z', 'income', 'EUR', '20', UNKNOWN),
  ]);
  const prices = { [WORLD]: 100, [OPEN]: 50, [UNKNOWN]: 8, EUR: 0.95 };
  upsertDailyPrices(db, Object.entries(prices).flatMap(([assetId, chf]) => ['2025-02-01', '2025-05-01', '2025-12-31'].map((day) => ({ assetId, day, chf, provider: 'test' }))));
  recomputeAll(db, '2026-01-10');
  return db;
}

describe('list of funds, shares and accounts at the end of a tax year', () => {
  it('rounds foreign interest after multiplying the original decimals', () => {
    const db = bankDb();
    const { id } = db.prepare("SELECT id FROM account WHERE type = 'bank'").get() as { id: string };
    insertMissingAssets(db, [{ id: 'CNY', symbol: 'CNY', name: 'Yuan', kind: 'fiat', decimals: 2 }]);
    upsertEntries(db, id, [{ accountExternalId: 'one', externalId: 'credit', time: '2025-05-01T12:00:00.000Z', groupId: 'credit', kind: 'income', asset: 'CNY', amount: '3', raw: null }]);
    upsertDailyPrices(db, [{ assetId: 'CNY', day: '2025-05-01', chf: 0.145, provider: 'test' }]);
    expect(buildBankList(db, 2025, NOW, null).accounts.find((row) => row.currency === 'CNY')).toMatchObject({ value: 0.44, interest: 0.44 });
  });

  it('uses the credited CHF value of a foreign dividend and its correction, separately from the year-end rate', () => {
    const db = bankDb();
    const { id } = db.prepare("SELECT id FROM entry WHERE external_id = 'dividend'").get() as { id: string };
    const dividend = () => buildBankList(db, 2025, NOW, null).securities.find((row) => row.isin === UNKNOWN.slice(5))!.received;
    expect(dividend()).toBe(19);
    setOverride(db, { entryId: id, ignored: false, kindOverride: null, chfValueOverride: 18.37 });
    expect(dividend()).toBe(18.37);
    expect(buildBankList(db, 2025, NOW, null).accounts.find((row) => row.currency === 'EUR')!.value).toBe(19);
    setOverride(db, { entryId: id, ignored: false, kindOverride: null, chfValueOverride: 0 });
    expect(dividend()).toBe(0);
    deleteOverride(db, id);
    expect(dividend()).toBe(19);
  });

  it('goes by the days on the statement of the bank, and tells a bonus from interest', () => {
    const db = bankDb();
    const { id } = upsertAccount(db, 'raiffeisen', { externalId: 'card', name: 'Privatkonto', type: 'bank', chain: null, historyComplete: true });
    const booking = (externalId: string, time: string, kind: RawEntry['kind'], amount: string, raw: object | null, groupId = externalId): RawEntry => ({ accountExternalId: 'card', externalId, time, groupId, kind, asset: 'CHF', amount, raw });
    upsertEntries(db, id, [
      booking('a', '2025-06-01T00:00:00.000Z', 'deposit', '3000', { day: '2025-06-01' }),
      // Paid with the card on 31 December, on the statement of January, with its fee.
      booking('b', '2025-12-31T09:25:00.000Z', 'withdrawal', '-640', { day: '2026-01-05' }),
      booking('b:fee', '2025-12-31T09:25:00.000Z', 'fee', '-2', null, 'b'),
      // Just after midnight, but still booked in the old year.
      booking('c', '2025-12-31T23:38:00.000Z', 'withdrawal', '-39', { booking_date: '2025-12-31' }),
      booking('d', '2025-12-31T00:00:00.000Z', 'income', '1.44', { day: '2025-12-31' }),
      booking('e', '2025-03-01T00:00:00.000Z', 'income', '80', { booking_date: '2025-03-01', bank_transaction_code: { code: 'REWARD' } }),
    ]);
    recomputeAll(db, '2026-01-10');
    const of = (year: number) => buildBankList(db, year, NOW, null).accounts.find((row) => row.name === 'Privatkonto');
    expect(of(2025)).toMatchObject({ balance: '3042.44', interest: 1.44, bonus: 80, estimated: false });
    expect(of(2026)).toMatchObject({ balance: '2400.44', interest: 0, bonus: 0 });
  });

  it('says what it had to work out for a broker, and which income had 35 % taken off', () => {
    const db = bankDb();
    const { id } = db.prepare("SELECT id FROM account WHERE type = 'depot'").get() as { id: string };
    const securities = { XX0000000003: null, XX0000000004: null, XX0000000009: { chf: 8, payments: [{ before: '2025-05-01', chf: 19 / 0.65 / 4 }] } };
    const list = () => buildBankList(db, 2025, NOW, { year: 2025, source: 'test', importedAt: NOW.toISOString(), coins: [], currencies: [], securities });
    const named = (assetId: string, day: string, amount: string) => insertSnapshots(db, [{ accountId: id, assetId, time: `${day}T23:59:59.000Z`, amount, aligned: true }]);
    const estimated = () => Object.fromEntries([...list().securities.map((row) => [row.isin.slice(-1), row.estimated]), ...list().accounts.map((row) => [row.currency, row.estimated])]);
    expect(estimated()).toEqual({ 3: true, 4: true, 9: true, EUR: true, CHF: false });
    named(WORLD, '2025-06-30', '10'); // Two more came after it.
    named(OPEN, '2025-12-31', '3');
    named(UNKNOWN, '2026-01-05', '4');
    named('EUR', '2025-05-01', '20');
    expect(estimated()).toEqual({ 3: true, 4: false, 9: true, EUR: false, CHF: false });
    expect(list().securities.map((row) => row.withheld)).toEqual([false, false, true]);
  });

  it('counts in the shares of the year end when they were split since', () => {
    const db = bankDb();
    const list = (chf: number) => buildBankList(db, 2025, NOW, { year: 2025, source: 'test', importedAt: NOW.toISOString(), coins: [], currencies: [], securities: { XX0000000003: { chf, payments: [{ before: '2025-07-01', chf: 50 }] }, XX0000000004: null, XX0000000009: null } }).securities[0];
    // 12 shares of today at 100: 1.2 of then at 1010, 1 of them on the day of the income.
    expect(list(1010)).toMatchObject({ units: '1.2', value: 1212, source: 'kursliste', income: 50 });
    // No usual split apart: something else.
    expect(list(1050)).toMatchObject({ units: '12', value: 1200, source: 'market', income: null });
  });

  it('takes value and income from the Kursliste, else the price of the day and what was paid', async () => {
    const db = bankDb();
    await importKurslisteZip(db, 2025, sampleZip(), 'test', NOW);
    const list = buildBankList(db, 2025, NOW, readKursliste(db, 2025));
    expect(list.reload).toBe(false);
    expect(list.securities).toMatchObject([
      // Income on the 10 units held on 30 June, value of all 12.
      { isin: 'XX0000000003', accountName: 'Depot', units: '12', value: 1254, source: 'kursliste', income: 12, received: 0 },
      { isin: 'XX0000000004', units: '3', value: 150, source: 'kursliste', income: null },
      { isin: 'XX0000000009', units: '4', value: 32, source: 'market', income: null, received: 19 },
    ]);
    expect(list.accounts).toMatchObject([
      { name: 'Verrechnungskonto', sourceName: 'Broker', currency: 'EUR', balance: '20', value: 18.6, interest: 0 },
      { name: 'Sparkonto Muster', sourceName: 'Raiffeisen', currency: 'CHF', balance: '1002.5', value: 1002.5, interest: 2.5 },
    ]);
    // The report about coins knows nothing of it.
    expect(buildTaxReport(db, 2025, NOW, readKursliste(db, 2025)).totals).toEqual({ wealthChf: 0, incomeChf: 0, entryCount: 0 });
  });

  it('asks for the Kursliste again when it was read before the securities were known, and never takes a value far off', () => {
    const db = bankDb();
    const list = { year: 2025, source: 'test', importedAt: NOW.toISOString(), coins: [], currencies: [] };
    const old = buildBankList(db, 2025, NOW, { ...list, securities: {} });
    expect(old).toMatchObject({ reload: true, securities: [{ source: 'market', value: 1200, income: null }, {}, {}] });
    const wrong = buildBankList(db, 2025, NOW, { ...list, securities: { XX0000000003: { chf: 11_000, payments: [] }, XX0000000004: null, XX0000000009: null } });
    expect(wrong).toMatchObject({ reload: false, securities: [{ source: 'market', value: 1200, income: null }, {}, {}] });
    expect(buildBankList(db, 2025, NOW, null)).toMatchObject({ reload: false, securities: [{ value: 1200 }, {}, {}] });
  });
});
