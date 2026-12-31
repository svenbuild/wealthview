// Funds, shares and accounts at banks and brokers in a tax year (docs/TAX-EXPORT.md): what the user copies into the
// Wertschriftenverzeichnis. Apart from the Steuerauszug, which is about coins only. Values and the taxable income per unit
// come from the ESTV Kursliste, else the app's price of 31.12. and the dividends it has booked.
import Big from 'big.js';
import { isBankAccount, type TaxBankList, type TaxSecurity } from '@wealthview/shared';
import { accountSourceName, holdingPlace, loadPortfolio } from '../api/routes/portfolio';
import type { Db } from '../db/db';
import { lastDailyPrices } from '../db/repo/prices';
import { dayOf } from '../prices/util';
import { engineEntries } from '../sync/recompute';
import { pushTo } from '../sync/maps';
import { printedSum, roundCents } from './format';
import { isinOfAsset, MAX_PRICE_GAP, type KurslisteYear } from './kursliste';
import { inTaxYear, swissMidnight, taxYearBounds } from './year';

interface Booked {
  /** The day on the bank's statement, which can be days after a card payment. */
  day: string | null;
  bonus: boolean;
}

/** What the banks say about their bookings, by entry; the parts of a booking (its fee, half of it) share its day. */
function bookedByBank(db: Db): (entry: { id: string; groupId: string }) => Booked {
  const rows = db
    .prepare(
      `SELECT entry.id, entry.group_id AS groupId, coalesce(json_extract(raw_json, '$.day'), json_extract(raw_json, '$.booking_date')) AS day,
        json_extract(raw_json, '$.bank_transaction_code.code') = 'REWARD' AS bonus
      FROM entry JOIN account ON account.id = entry.account_id WHERE account.type = 'bank'`,
    )
    .all() as { id: string; groupId: string; day: string | null; bonus: number | null }[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byGroup = new Map(rows.filter((row) => row.day !== null).map((row) => [row.groupId, row.day]));
  return ({ id, groupId }) => ({ day: byId.get(id)?.day ?? byGroup.get(groupId) ?? null, bonus: byId.get(id)?.bonus === 1 });
}

/** What is left of an income after 35 % Verrechnungssteuer. */
const AFTER_WITHHOLDING = 0.65;

/**
 * Into how many a share of the year end was split since: the app counts in the shares of today, the Kursliste and the
 * statement of that day in those of then. 1 unless the two prices are a usual split apart.
 */
function splitSince(listed: number, close: number): number {
  return SPLITS.find((times) => Math.abs(listed / close / times - 1) <= SAME_PRICE) ?? 1;
}
const SPLITS = [2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 50, 100, 1000];
/** Closes of two exchanges on one day lie this close. */
const SAME_PRICE = 0.03;

export function buildBankList(db: Db, year: number, now: Date, kursliste: KurslisteYear | null): TaxBankList {
  const bounds = taxYearBounds(year);
  const p = loadPortfolio(db, 'CHF', now);
  const entries = engineEntries(db).filter((entry) => {
    const account = p.accounts.get(entry.accountId);
    return account !== undefined && isBankAccount(account);
  });
  const booked = bookedByBank(db);
  const lastDay = `${year}-12-31`;
  /** On the statement of the year end; a broker's entries have only their time. */
  const isIn = (entry: (typeof entries)[number]) => {
    const { day } = booked(entry);
    return day === null ? Date.parse(entry.time) < bounds.end : day <= lastDay;
  };
  const isOfYear = (entry: (typeof entries)[number]) => {
    const { day } = booked(entry);
    return day === null ? inTaxYear(bounds, entry.time) : day.startsWith(`${year}-`);
  };
  const confirmed = db.prepare('SELECT max(time) FROM balance_snapshot WHERE account_id = ? AND asset_id = ? AND substr(time, 1, 10) <= ?').pluck();
  /** A depot is worked out: exact is only what the broker named, as long as nothing was booked after it. */
  const isEstimated = (own: typeof entries) => {
    const { accountId, assetId } = own[0]!;
    if (p.accounts.get(accountId)!.type !== 'depot') return false;
    const named = confirmed.get(accountId, assetId, lastDay) as string | null;
    return named === null || own.some((entry) => entry.time > named && isIn(entry));
  };
  const held = new Map<string, typeof entries>();
  /** What came in, by account and what it came from: dividends of a security, interest of a currency. */
  const income = new Map<string, number[]>();
  const bonus = new Map<string, number[]>();
  for (const entry of entries) {
    pushTo(held, `${entry.accountId}|${entry.assetId}`, entry);
    if (entry.kind !== 'income' || !isOfYear(entry)) continue;
    const price = p.price(entry.assetId, dayOf(entry.time));
    const credited = entry.chfValueOverride ?? entry.quoteChf ?? (price === null ? 0 : new Big(price).times(entry.amount).toNumber());
    pushTo(booked(entry).bonus ? bonus : income, `${entry.accountId}|${entry.ofAsset ?? entry.assetId}`, credited);
  }
  const closes = new Map(lastDailyPrices(db, [...new Set(entries.map((entry) => entry.assetId))], `${year}-12-31`).map((price) => [price.assetId, price.chf]));
  const unitsAt = (own: typeof entries, moment: number) => own.reduce((sum, entry) => (Date.parse(entry.time) < moment ? sum.plus(entry.amount) : sum), new Big(0));
  const total = (key: string) => printedSum(income.get(key) ?? []);

  const list: TaxBankList = { securities: [], accounts: [], reload: false };
  for (const [key, own] of held) {
    const { accountId, assetId } = own[0]!;
    const units = own.reduce((sum, entry) => (isIn(entry) ? sum.plus(entry.amount) : sum), new Big(0));
    const close = closes.get(assetId) ?? null;
    const isin = isinOfAsset(assetId);
    const { account } = holdingPlace(db, p, { accountId, assetId });
    const accountName = account?.name ?? p.accounts.get(accountId)!.label ?? p.accounts.get(accountId)!.name;
    if (isin === null) {
      const rate = assetId === 'CHF' ? 1 : (kursliste?.currencies.find((item) => item.code === assetId)?.chf ?? close);
      const interest = total(key);
      const given = printedSum(bonus.get(key) ?? []);
      if (units.eq(0) && interest === 0 && given === 0) continue;
      list.accounts.push({ name: accountName, sourceName: accountSourceName(p, accountId), currency: assetId, balance: units.toFixed(), value: rate === null ? null : roundCents(units.times(rate).toNumber()).toNumber(), interest, bonus: given, estimated: isEstimated(own) });
      continue;
    }
    const listed = kursliste?.securities[isin];
    // Another security, or nothing to compare with: not used, like a coin with a value far off.
    const split = listed?.chf != null && close !== null ? splitSince(listed.chf, close) : 1;
    const fits = listed?.chf != null && (close === null || Math.abs(listed.chf / split / close - 1) <= MAX_PRICE_GAP);
    const payments = (listed?.payments ?? []).map(({ before, chf }) => ({ units: unitsAt(own, swissMidnight(before)).div(split), chf })).filter((payment) => !payment.units.eq(0));
    const row: TaxSecurity = {
      name: p.assets.get(assetId)?.name ?? isin,
      isin,
      accountName,
      units: units.div(split).round(6).toFixed(),
      value: fits || close !== null ? roundCents((fits ? units.div(split).times(listed.chf!) : units.times(close!)).toNumber()).toNumber() : null,
      source: fits ? 'kursliste' : 'market',
      income: fits && payments.every((payment) => payment.chf !== null) ? printedSum(payments.map((payment) => payment.units.times(payment.chf!).toNumber())) : null,
      received: total(key),
      withheld: false,
      estimated: isEstimated(own),
    };
    row.withheld = !!row.income && Math.abs(row.received / row.income - AFTER_WITHHOLDING) < 0.005;
    if (units.eq(0) && payments.length === 0 && row.received === 0) continue;
    if (kursliste && listed === undefined) list.reload = true;
    list.securities.push(row);
  }
  list.securities.sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  list.accounts.sort((a, b) => a.sourceName.localeCompare(b.sourceName) || a.name.localeCompare(b.name));
  return list;
}
