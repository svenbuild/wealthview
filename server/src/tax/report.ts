// The tax report of one Swiss tax year (docs/TAX-EXPORT.md): per provider the holdings at 31.12. 24:00 Swiss time
// valued with the ESTV Kursliste, the income received in the year and every entry of the year. Pure data; the PDF
// and the CSV are drawn from it. Holdings come from the engine's own replay, stopped at the year end, so they are the
// app's quantities (transfers still in flight at the year end stay "in transit").
import Big from 'big.js';
import { addDays, BANK_KINDS, entryOrigin, isBankAccount, isFuturesPosition, MANUAL_SOURCE_ID, TRANSIT_ACCOUNT_ID, TRANSIT_SOURCE_ID, type Account, type Asset, type Entry, type EntryKind, type PriceDaily } from '@wealthview/shared';
import type { Db } from '../db/db';
import { allEntries, entriesById } from '../db/repo/entries';
import type { EngineResult } from '../engine/index';
import { replay } from '../engine/replay';
import type { Ledger } from '../engine/costBasis';
import { tradeOf } from '../api/routes/analytics';
import { isFee, loadPortfolio, sourceName, transactionContext, transactionRow } from '../api/routes/portfolio';
import { FUTURES_ACCOUNT } from '../connectors/kraken/ledger';
import { lastDailyPrices } from '../db/repo/prices';
import { STALE_PRICE_DAYS } from '../prices/index';
import { PRICE_SOURCE_NAMES } from '../prices/names';
import { dayOf } from '../prices/util';
import { engineInputs, taxEntries } from '../sync/recompute';
import { abs, incomeRows } from './activity';
import { printedSum } from './format';
import { matchKursliste, type KurslisteYear, type RateMatch } from './kursliste';
import { inTaxYear, taxYearBounds } from './year';

/**
 * Where the 31.12. value per unit comes from: the Kursliste, the app's market price, CHF itself, or (without any rate)
 * the purchase price in CHF, as the tax offices ask (docs/TAX-EXPORT.md).
 */
export type RateSource = RateMatch['source'] | 'cost';

/** Rate x quantity in decimals (3 x 0.145 is 0.435, not 0.43499999...), so the row rounds like the printed product. */
const times = (rate: number, quantity: Big | string) => new Big(rate).times(quantity).toNumber();

/** Price sources in German, by the name stored with each daily price. */
const PRICE_SOURCES: Record<string, string> = {
  ...PRICE_SOURCE_NAMES,
  'usd-peg': 'Bindung an den US-Dollar',
  demo: 'Beispieldaten',
  ecb: 'Europäische Zentralbank',
};

export interface HoldingLine {
  assetId: string;
  symbol: string;
  name: string;
  fiat: boolean;
  quantity: string;
  /** CHF per unit at 31.12. (from the purchase price without any rate); null when that is unknown too. */
  unitChf: number | null;
  valueChf: number | null;
  rateSource: RateSource;
  /** For a market price: where it comes from ("Binance"), and the day of the close when it is not 31.12. */
  market: { source: string; day: string } | null;
  /** Valor number of the Kursliste entry, if it has one. */
  valor: string | null;
}

export interface IncomeLine {
  entryId: string;
  time: string;
  assetId: string;
  symbol: string;
  name: string;
  quantity: string;
  /** CHF value when received (the app's income figure); null without a price that day. */
  valueChf: number | null;
}

/** `futures_gain`: what a futures contract made, a capital gain and no income. */
export type LineKind = EntryKind | 'futures_gain';

export interface EntryLine {
  entryId: string;
  time: string;
  groupId: string;
  /** Kind as the app shows it (matched transfers are transfer_in/out). */
  kind: LineKind;
  /** Left out of every figure (the user marked it ignored in the app). */
  ignored: boolean;
  accountName: string;
  assetId: string;
  symbol: string;
  fiat: boolean;
  quantity: string;
  /** CHF per unit on the entry's day (the app's price); null without one. */
  priceChf: number | null;
  /** quantity x priceChf (signed); null without a price. */
  valueChf: number | null;
  /**
   * The app's CHF value of the transaction (positive): for a trade leg the whole trade as on the Trades page (manual
   * value, reported quote, else one side priced like the engine does), else the entry's manual or reported value, else
   * its market value; null without any.
   */
  transactionValueChf: number | null;
  /** Fee in CHF the engine booked for this entry (a fee leg, or what a transfer lost on the way); 0 when none. */
  feeChf: number | null;
  /** For a transfer between own accounts: the provider on the other side. */
  counterpart: string | null;
  txHash: string | null;
  note: string | null;
}

export interface ProviderReport {
  /** Source id, or "transit" for coins on their way between two own accounts at the year end. */
  id: string;
  name: string;
  kind: string;
  accounts: string[];
  holdings: HoldingLine[];
  income: IncomeLine[];
  entries: EntryLine[];
  /** Sums of the rows as printed (each to the cent), like a bank statement. */
  totals: {
    holdingsChf: number;
    incomeChf: number;
    entryCount: number;
  };
}

interface KurslisteStatus {
  /** null: no Kursliste stored for the year. */
  source: string | null;
  importedAt: string | null;
  matched: RateMatch[];
  /** Held at 31.12. but not (safely) found in the Kursliste: valued with the app's own price. */
  missing: RateMatch[];
}

export interface TaxReport {
  year: number;
  createdAt: string;
  providers: ProviderReport[];
  totals: { wealthChf: number; incomeChf: number; entryCount: number };
  kursliste: KurslisteStatus;
  /** What the owner should check before handing the document in (Taxes page): no rate, unvalued income, ... */
  openPoints: string[];
}

interface Held {
  quantity: Big;
  /** Purchase cost in CHF (the engine's average cost of the quantity). */
  cost: number;
}

/** Quantities and their cost per account and asset in the ledger right now (copied). */
function snapshot(ledger: Ledger | null): Map<string, Map<string, Held>> {
  const result = new Map<string, Map<string, Held>>();
  for (const position of ledger?.positions() ?? []) {
    const assets = result.get(position.accountId) ?? new Map<string, Held>();
    assets.set(position.assetId, { quantity: position.quantity, cost: ledger!.costOf(position.accountId, position.assetId, position.quantity) });
    result.set(position.accountId, assets);
  }
  return result;
}

/**
 * Holdings of every account at a moment: the engine's replay stopped right before the first step at or after it.
 * Also returns the engine result of the full replay, hidden sources and assets included (its income flows are the
 * app's income figures when nothing is hidden).
 */
function holdingsAt(db: Db, time: number, today: string): { holdings: Holdings; result: EngineResult } {
  const input = engineInputs(db, today, taxEntries(db)).find((item) => item.currency === 'CHF')!;
  const before = lastReplays.get(db);
  const run = (previous?: EngineResult) => {
    let atTime: Holdings | null = null;
    let last: Ledger | null = null;
    const result = replay(
      input,
      {
        start: (ledger) => {
          last = ledger;
        },
        beforeStep: (stepTime, ledger) => {
          if (atTime === null && stepTime >= time) atTime = snapshot(ledger);
        },
      },
      previous,
    );
    return { holdings: atTime ?? snapshot(last), result };
  };
  /** Whether a run that started on `day` saw no step before `moment`: what was held then is what it was the last time. */
  const startsAfter = (day: string | null | undefined, moment: number) => Boolean(day) && Date.parse(`${day}T00:00:00Z`) > moment;
  let { holdings, result } = run(before?.result);
  const kept = [...(before?.holdings ?? [])].filter(([moment]) => startsAfter(result.state?.resumedAt, moment));
  if (startsAfter(result.state?.resumedAt, time)) {
    const known = kept.find(([moment]) => moment === time)?.[1];
    if (known) holdings = known;
    else ({ holdings, result } = run());
  }
  lastReplays.set(db, { result, holdings: new Map([...kept, [time, holdings]]) });
  return { holdings, result };
}

type Holdings = Map<string, Map<string, Held>>;
/** The last replay per database and the holdings it gave at each moment asked for: the next one starts at the first change. */
const lastReplays = new WeakMap<Db, { result: EngineResult; holdings: Map<number, Holdings> }>();

export function buildTaxReport(db: Db, year: number, now: Date, kursliste: KurslisteYear | null): TaxReport {
  const bounds = taxYearBounds(year);
  const yearEndDay = `${year}-12-31`;
  const whole = loadPortfolio(db, 'CHF', now);
  // Bank accounts are left out as if they did not exist (taxEntries).
  const accounts = new Map([...whole.accounts].filter(([, account]) => !isBankAccount(account)));
  const p = { ...whole, accounts, sources: whole.sources.filter((source) => !BANK_KINDS.has(source.kind)) };
  const { holdings, result } = holdingsAt(db, bounds.end, dayOf(now));
  const known = (id: string): Asset => p.assets.get(id) ?? { id, symbol: id, name: id, kind: 'crypto', decimals: 8, priceRef: null, hidden: false };
  // The name of a contract says how it stands today, not at the year end.
  const asset = (id: string): Asset => (isFuturesPosition(id) ? { ...known(id), name: `${known(id).symbol}, offener Terminkontrakt` } : known(id));
  const isFutures = ({ accountId }: { accountId: string }) => p.accounts.get(accountId)?.externalId === FUTURES_ACCOUNT;
  const isFiat = (id: string) => asset(id).kind === 'fiat' || id === 'CHF';

  // Year-end rates of every held asset: Kursliste first, else the stored daily close of 31.12. (or the last one before
  // it) that the app values with; its rate, day and source come from that one row (never a live quote or a price
  // kept only for charts).
  const heldAssets = new Set([...holdings.values()].flatMap((assets) => [...assets.keys()]));
  const closes = new Map<string, PriceDaily>();
  for (const price of lastDailyPrices(db, [...heldAssets], yearEndDay)) closes.set(price.assetId, price);
  const rates = matchKursliste(
    [...heldAssets].map((id) => ({ asset: asset(id), fiat: isFiat(id), appChf: closes.get(id)?.chf ?? null })),
    kursliste,
  );
  const rateOf = new Map(rates.map((rate) => [rate.assetId, rate]));
  const marketOf = (assetId: string) => {
    const close = closes.get(assetId)!;
    return { source: PRICE_SOURCES[close.provider] ?? close.provider, day: close.day };
  };

  const holdingLines = (assets: Map<string, Held> | undefined): (HoldingLine & { costChf: number })[] =>
    [...(assets ?? new Map<string, Held>())].map(([assetId, held]) => {
      const rate = rateOf.get(assetId)!;
      const line = {
        assetId,
        symbol: asset(assetId).symbol,
        name: asset(assetId).name,
        fiat: isFiat(assetId),
        quantity: held.quantity.toFixed(),
        valor: rate.valor,
        costChf: held.cost,
      };
      // Without any rate: the purchase price in CHF when the engine knows one (a cost of 0 means unknown: no value).
      if (rate.source === 'none') {
        return held.cost > 0
          ? { ...line, unitChf: held.cost / Number(held.quantity), valueChf: held.cost, rateSource: 'cost' as const, market: null }
          : { ...line, unitChf: null, valueChf: null, rateSource: 'none' as const, market: null };
      }
      return { ...line, unitChf: rate.chf, valueChf: times(rate.chf!, held.quantity), rateSource: rate.source, market: rate.source === 'app' ? marketOf(assetId) : null };
    });

  // Entries of the year (all of them, ignored ones too, so the counts match the database). Transfers as matched by
  // the same replay as the holdings (the stored run may be a sync behind).
  const context = transactionContext(db, { ...p, meta: result.meta });
  // Newest first, as the legs of a group are read below.
  const all = allEntries(db).filter((entry) => accounts.has(entry.accountId)).reverse();
  const byId = entriesById(db);
  const sourceOfAccount = (accountId: string) => p.accounts.get(accountId)?.sourceId ?? '';
  // Oldest first; the lines of one transaction together: what came in, what went out, then the fee.
  const rank = (entry: (typeof all)[number]) => (entry.kind === 'fee' ? 3 : entry.kind !== 'trade' ? 2 : entry.amount.startsWith('-') ? 1 : 0);
  const yearEntries = all
    .filter((entry) => inTaxYear(bounds, entry.time))
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || a.groupId.localeCompare(b.groupId) || rank(a) - rank(b) || a.id.localeCompare(b.id));

  // Fees as the engine books them (also the part of a transfer that never arrived), per entry.
  const fees = new Map<string, number | null>();
  for (const flow of result.flows) {
    if (!isFee(flow)) continue;
    const known = fees.get(flow.entryId);
    fees.set(flow.entryId, known === null || flow.value === null ? null : (known ?? 0) + Math.abs(flow.value));
  }
  // The counted legs of each entry group, for the value of a trade (ignored legs left out, like the Trades page).
  const groupLegs = new Map<string, (typeof all)[number][]>();
  for (const entry of all) {
    if (context.overrides.get(entry.id)?.ignored) continue;
    groupLegs.set(entry.groupId, [...(groupLegs.get(entry.groupId) ?? []), entry]);
  }
  const transactionValue = (entry: (typeof all)[number], kind: EntryKind, marketValue: number | null): number | null => {
    const trade = kind === 'trade' ? tradeOf(context, groupLegs.get(entry.groupId) ?? [entry]) : null;
    if (trade?.whole) return abs(trade.value());
    return abs(context.overrides.get(entry.id)?.chfValueOverride ?? entry.quoteChf ?? marketValue);
  };
  const entryLine = (entry: (typeof all)[number]): EntryLine => {
    const row = transactionRow(context, entry);
    const others = (row.transfer?.otherEntryIds ?? []).map((id) => byId.get(id)).filter((item) => item !== undefined);
    const priceChf = p.price(entry.assetId, dayOf(entry.time));
    return {
      entryId: entry.id,
      time: entry.time,
      groupId: entry.groupId,
      kind: row.kind === 'income' && isFutures(entry) ? 'futures_gain' : row.kind,
      ignored: row.override?.ignored === true,
      accountName: row.accountName,
      assetId: entry.assetId,
      symbol: row.symbol,
      fiat: isFiat(entry.assetId),
      quantity: entry.amount,
      priceChf,
      valueChf: row.value,
      transactionValueChf: transactionValue(entry, row.kind, row.value),
      feeChf: fees.has(entry.id) ? fees.get(entry.id)! : 0,
      // The other providers; between two accounts of one provider (a bridge), the other account.
      counterpart:
        others.length === 0
          ? null
          : [
              ...new Set(
                others.map((other) =>
                  sourceOfAccount(other.accountId) === sourceOfAccount(entry.accountId)
                    ? (p.accounts.get(other.accountId)?.name ?? other.accountId)
                    : sourceName(p, sourceOfAccount(other.accountId)),
                ),
              ),
            ].join(', '),
      txHash: entry.txHash,
      note: originNote(entry),
    };
  };

  // Income: the engine's income flows of entries in the year, at their value when received.
  const incomeLines = result.flows
    .filter((flow) => flow.kind === 'income' && !isFutures(flow))
    .flatMap((flow): (IncomeLine & { accountId: string })[] => {
      const entry = byId.get(flow.entryId);
      if (!entry || !inTaxYear(bounds, entry.time)) return [];
      const { symbol, name } = asset(flow.assetId);
      return [{ entryId: entry.id, time: entry.time, assetId: flow.assetId, symbol, name, quantity: flow.quantity, valueChf: flow.value, accountId: flow.accountId }];
    })
    .sort((a, b) => a.time.localeCompare(b.time) || a.entryId.localeCompare(b.entryId));

  // The source of manual entries only once it has an account.
  const withAccounts = p.sources.filter((source) => source.id !== MANUAL_SOURCE_ID || [...p.accounts.values()].some((account) => account.sourceId === source.id));
  const providers: ProviderReport[] = withAccounts.map((source) => {
    const accounts = [...p.accounts.values()].filter((account) => account.sourceId === source.id);
    const accountIds = new Set(accounts.map((account) => account.id));
    const holdingRows = accounts.flatMap((account) => holdingLines(holdings.get(account.id)));
    const entries = yearEntries.filter((entry) => accountIds.has(entry.accountId)).map(entryLine);
    const income = incomeLines.filter((line) => accountIds.has(line.accountId)).map(({ accountId: _accountId, ...line }) => line);
    return provider(source.id, source.name, source.kind, accounts, mergeHoldings(holdingRows), income, entries);
  });
  const transit = mergeHoldings(holdingLines(holdings.get(TRANSIT_ACCOUNT_ID)));
  if (transit.length > 0) providers.push(provider(TRANSIT_SOURCE_ID, 'Unterwegs zwischen eigenen Konten', 'transit', [], transit, [], []));

  const kurslisteStatus: KurslisteStatus = {
    source: kursliste?.source ?? null,
    importedAt: kursliste?.importedAt ?? null,
    matched: rates.filter((rate) => rate.source === 'kursliste'),
    // Every held asset without a Kursliste value, hidden ones too: a holding never leaves the wealth silently.
    missing: rates.filter((rate) => rate.source === 'app' || rate.source === 'none'),
  };
  const report: TaxReport = {
    year,
    createdAt: now.toISOString(),
    providers,
    totals: {
      wealthChf: printedSum(providers.map((item) => item.totals.holdingsChf)),
      incomeChf: printedSum(providers.map((item) => item.totals.incomeChf)),
      entryCount: yearEntries.length,
    },
    kursliste: kurslisteStatus,
    openPoints: [],
  };
  // Transfers waiting for a review that touch the year.
  const inYear = (id: string) => {
    const entry = byId.get(id);
    return entry !== undefined && inTaxYear(bounds, entry.time);
  };
  const reviews = result.meta.reviewCandidates.filter((item) => [item.outEntryId, ...item.inEntryIds, ...(item.outEntryIds ?? [])].some(inYear)).length;
  report.openPoints = openPoints(report, reviews, [...p.accounts.values()]);
  return report;
}

/** One line per asset (a source with several accounts holds the same coin more than once). Exported for tests. */
export function mergeHoldings(lines: (HoldingLine & { costChf: number })[]): HoldingLine[] {
  const merged = new Map<string, HoldingLine & { costChf: number }>();
  for (const line of lines) {
    const known = merged.get(line.assetId);
    if (!known) merged.set(line.assetId, { ...line });
    else {
      known.quantity = new Big(known.quantity).plus(line.quantity).toFixed();
      known.costChf += line.costChf;
      // Without a rate: the purchase price of all accounts together, whatever account comes first.
      if (known.rateSource === 'cost' || known.rateSource === 'none') {
        known.rateSource = known.costChf > 0 ? 'cost' : 'none';
        known.valueChf = known.costChf > 0 ? known.costChf : null;
        known.unitChf = known.costChf > 0 && Number(known.quantity) !== 0 ? known.costChf / Number(known.quantity) : null;
      } else if (known.unitChf !== null) known.valueChf = times(known.unitChf, known.quantity);
    }
  }
  return [...merged.values()].map(({ costChf: _costChf, ...line }) => line).sort((a, b) => Number(a.fiat) - Number(b.fiat) || (b.valueChf ?? 0) - (a.valueChf ?? 0) || a.symbol.localeCompare(b.symbol));
}

/** The note of an entry, marked when the user made it by hand. */
function originNote(entry: Pick<Entry, 'externalId' | 'note'>): string | null {
  const origin = entryOrigin(entry.externalId);
  if (origin !== 'manual') return entry.note;
  return entry.note ? `Manuell erfasst: ${entry.note}` : 'Manuell erfasst';
}

function provider(id: string, name: string, kind: string, accounts: Account[], holdings: HoldingLine[], income: IncomeLine[], entries: EntryLine[]): ProviderReport {
  return {
    id,
    name,
    kind,
    accounts: accounts.map((account) => account.name),
    holdings,
    income,
    entries,
    totals: {
      holdingsChf: printedSum(holdings.map((line) => line.valueChf)),
      // The sum of the printed income rows (a month of many receipts is one row, rounded once).
      incomeChf: printedSum(incomeRows(income).map((asset) => asset.valueChf)),
      entryCount: entries.length,
    },
  };
}

function openPoints(report: TaxReport, reviewCount: number, accounts: Account[]): string[] {
  const points: string[] = [];
  if (report.kursliste.source === null) {
    points.push(`Keine ESTV-Kursliste ${report.year} geladen: alle Werte per 31.12. sind Marktkurse dieses Tages.`);
  }
  for (const item of report.kursliste.missing) {
    points.push(
      item.source === 'none'
        ? `${item.symbol}: kein Kurs per 31.12. (nicht in der Kursliste, kein Marktkurs). Bewertet mit dem durchschnittlichen Kaufpreis der erfassten Zugänge (Zugänge ohne Wert zählen 0); ohne bekannten Kaufpreis fehlt der Steuerwert im Total.`
        : `${item.symbol}: ${item.reason} Bewertet mit dem Marktkurs per 31.12.`,
    );
  }
  // A market price that is not the close of the last days of the year.
  const lastDays = addDays(`${report.year}-12-31`, -STALE_PRICE_DAYS);
  for (const line of new Map(report.providers.flatMap((item) => item.holdings).map((line) => [line.assetId, line])).values()) {
    if (line.market && line.market.day < lastDays) points.push(`${line.symbol}: der letzte Marktkurs ist vom ${line.market.day.split('-').reverse().join('.')}, nicht vom 31.12.`);
  }
  const unvaluedIncome = report.providers.flatMap((item) => item.income).filter((line) => line.valueChf === null);
  if (unvaluedIncome.length > 0) {
    const symbols = [...new Set(unvaluedIncome.map((line) => line.symbol))].join(', ');
    points.push(`${unvaluedIncome.length} ${unvaluedIncome.length === 1 ? 'Ertrag' : 'Erträge'} (${symbols}) ohne Marktkurs am Tag des Zuflusses: nicht im Total der Erträge.`);
  }
  if (reviewCount > 0) {
    points.push(`${reviewCount} ${reviewCount === 1 ? 'Übertrag' : 'Überträge'} in der App zu prüfen (bis zur Bestätigung als Auszahlung und Einzahlung gezählt).`);
  }
  for (const account of accounts) {
    if (account.id !== TRANSIT_ACCOUNT_ID && !account.backfillComplete) points.push(`${account.name}: die Transaktionen sind noch nicht vollständig geladen.`);
  }
  return points;
}
