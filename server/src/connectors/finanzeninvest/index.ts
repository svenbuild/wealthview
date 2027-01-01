// Finanzen Invest (the broker once called finanzen.net zero, at Baader Bank). It has no interface and lists no purchases
// in a file: the depot is worked out (depot.ts) from the bank's bookings, the savings plans and the file with the
// positions, which the user adds when they like. No login.
import Big from 'big.js';
import { addDays, type BankBooking, type Connector, type EntryPage, type RawAccount, type RawAsset, type RawBalance, type SyncContext } from '@wealthview/shared';
import { SwitchedOffError } from '../../http/index';
import { createYahoo, type DayPrice } from '../../prices/yahoo';
import { isinIn } from '../raiffeisen/bookings';
import { amountOf, DEPOT, depotEntries, plannedBuys, plansOf, text } from './depot';
import { isPositionsFile, readPositions, type Snapshot } from './positions';

/** Prices are read from this long before the first thing known: what was held already came in earlier. */
const EARLIER_DAYS = 2 * 365;
const DAY = '^\\d{4}-\\d{2}-\\d{2}$';
const AMOUNT = '^\\d+([.,]\\d{1,2})?$';

const ACCOUNT: RawAccount = { externalId: DEPOT, name: 'Depot', type: 'depot', chain: null, historyComplete: true };
const isRecentDay = (day: string) => new RegExp(DAY).test(day) && day >= '2000' && !Number.isNaN(Date.parse(day));
const cashOf = (config: Record<string, unknown>) => (text(config.cash) === '' ? null : { amount: amountOf(config.cash), day: text(config.cashDay) });
/** Kept with the secrets: they outlive a change of the settings, and are encrypted. */
const snapshotsOf = (secrets: Record<string, string>): Snapshot[] => (secrets.positions ? (JSON.parse(secrets.positions) as Snapshot[]) : []);

/** "Example World UCITS ETF 1C" is "Example World" in a list. */
const shortName = (name: string) => name.replace(/ UCITS ETF.*$| (Corporation|Inc\.?|PLC)$/i, '');

async function depotOf(ctx: SyncContext, snapshots: Snapshot[]): Promise<Pick<EntryPage, 'entries' | 'assets' | 'balances'>> {
  const bookings: BankBooking[] = ctx.bookingsWith('finanzeninvest');
  const plans = plansOf(ctx.config);
  const cash = cashOf(ctx.config);
  const until = addDays(ctx.now().toISOString().slice(0, 10), -1);
  const positions = snapshots.flatMap((snapshot) => snapshot.positions);
  const isins = [...new Set([...bookings.flatMap((booking) => isinIn(booking.text) ?? []), ...plans.map((plan) => plan.isin), ...positions.map((position) => position.isin)])];
  const first = [until, ...bookings.map((booking) => booking.time.slice(0, 10)), ...snapshots.map((snapshot) => snapshot.day), ...plans.map((plan) => plan.from)].sort()[0]!;
  const from = addDays(first, -EARLIER_DAYS);

  const yahoo = createYahoo(ctx.http);
  const prices = new Map<string, DayPrice[]>();
  const assets: RawAsset[] = [];
  for (const isin of isins) {
    const days = await yahoo.prices(isin, 'EUR', from, until);
    // Without prices nothing can be said about it: better the depot of the last sync than half of one.
    if (days.length === 0) throw new Error(`No prices found for ${isin}`);
    prices.set(isin, days);
    const name = (await yahoo.find(isin))!.name;
    assets.push({ id: `ISIN:${isin}`, symbol: shortName(name), name, kind: positions.find((position) => position.isin === isin)?.kind ?? 'fund', decimals: 3 });
  }
  const eurInChf = await yahoo.rates('EUR', 'CHF', from, until);
  if (eurInChf.length === 0) throw new Error('No exchange rate found for the euro');
  const splits = new Map(isins.map((isin) => [isin, yahoo.splits(isin)]));
  const entries = depotEntries({ bookings, plans, snapshots, cash, prices, splits, eurInChf, until });
  // A purchase that was stored and is still planned, but not among them: an answer with days missing.
  const planned = plannedBuys(plans, bookings, ctx.now().toISOString().slice(0, 10));
  const ids = new Set(entries.map((entry) => entry.externalId));
  if (planned.some(({ id }) => !ids.has(`${id}:units`) && ctx.isKnown(DEPOT, `${id}:units`))) throw new Error('The price source is missing days it had before');
  // A file may be from before a purchase of its day (booked at 16:00), which may have no price yet.
  const balance = (asset: string, amount: string, day: string): RawBalance => {
    const end = `${day}T23:59:59.000Z`;
    const held = entries.filter((entry) => entry.asset === asset && entry.time <= end).reduce((sum, entry) => sum.plus(entry.amount), new Big(0));
    const open = planned.some((buy) => buy.day === day && !ids.has(`${buy.id}:units`));
    return { accountExternalId: DEPOT, asset, amount, time: held.eq(amount) && !open ? end : `${day}T15:59:59.000Z`, aligned: true };
  };
  return {
    entries,
    assets,
    // Older files too: the tax list says which year ends the broker confirmed.
    balances: [...snapshots.flatMap(({ day, positions }) => positions.map((position) => balance(`ISIN:${position.isin}`, position.quantity, day))), ...(cash ? [balance('EUR', cash.amount.toFixed(), cash.day)] : [])],
  };
}

export const finanzenInvestConnector: Connector = {
  kind: 'finanzeninvest',
  displayName: 'Finanzen Invest',
  followsBanks: true,
  configFields: [
    {
      key: 'plans',
      label: 'Savings plans',
      type: 'list',
      help: 'Purchases are added automatically at that day\'s price. A positions file from the broker (Add files) corrects the share counts. To change the amount, add the plan again with its new start date. Enter 0 to end it.',
      itemFields: [
        { key: 'isin', label: 'ISIN', type: 'text', required: true, pattern: '^\\s*[A-Za-z]{2}[A-Za-z0-9]{10}\\s*$' },
        { key: 'amount', label: 'EUR per month', type: 'text', required: true, pattern: AMOUNT },
        { key: 'day', label: 'Day of the month', type: 'text', required: true, pattern: '^([1-9]|[12]\\d|3[01])$' },
        { key: 'from', label: 'Paid from the clearing account since (YYYY-MM-DD)', type: 'text', required: true, pattern: DAY },
      ],
    },
    { key: 'cash', label: 'Cash in the clearing account in EUR', type: 'text', pattern: AMOUNT, help: 'As shown by the broker. Later transfers and purchases are added from there.' },
    { key: 'cashDay', label: 'at the end of this day (YYYY-MM-DD)', type: 'text', pattern: DAY },
  ],

  checkConfig(config) {
    for (const plan of plansOf(config)) {
      // Also a year with a digit missing: it would buy every month since then.
      if (!isRecentDay(plan.from)) throw new Error(`${plan.from} is not a valid date`);
    }
    const cash = cashOf(config);
    if (cash && !isRecentDay(cash.day)) throw new Error('Enter the date of this cash balance');
  },

  async test(ctx) {
    const snapshots = snapshotsOf(ctx.secrets);
    return { ok: true, message: `${ctx.bookingsWith('finanzeninvest').length} transactions from your bank, ${snapshots.length > 0 ? `positions from ${snapshots.at(-1)!.day}` : 'no positions file yet'}` };
  },

  async listAccounts() {
    return [ACCOUNT];
  },

  async *fetchEntries(ctx) {
    const day = ctx.now().toISOString().slice(0, 10);
    const page = { window: { from: day, to: day }, cursor: null, windowDone: true, checkpoint: { day } };
    try {
      yield { ...page, ...(await depotOf(ctx, snapshotsOf(ctx.secrets))), replacesAll: true };
    } catch (error) {
      if (!(error instanceof SwitchedOffError)) throw error;
      // The user wants no prices from Yahoo: the depot stays as the last sync left it.
      yield { ...page, entries: [] };
    }
  },

  fileAccounts: (data) => (isPositionsFile(data) ? [DEPOT] : null),

  /** Funds held in the newest file that no plan buys and no booking of a bank names. */
  fundsWithoutPlan(ctx) {
    const newest = snapshotsOf(ctx.secrets).at(-1);
    if (!newest) return [];
    const planned = new Set(plansOf(ctx.config).map((plan) => plan.isin));
    const open = newest.positions.filter((position) => position.kind === 'fund' && !planned.has(position.isin));
    if (open.length === 0) return [];
    const booked = new Set(ctx.bookingsWith('finanzeninvest').map((booking) => isinIn(booking.text)));
    return open.filter((position) => !booked.has(position.isin)).map(({ isin, name }) => ({ isin, name: shortName(name), day: newest.day }));
  },

  async importFile(ctx, file) {
    const added = readPositions(file.data);
    const snapshots = [...snapshotsOf(ctx.secrets).filter((snapshot) => snapshot.day !== added.day), added].sort((a, b) => a.day.localeCompare(b.day));
    return { accounts: [ACCOUNT], ...(await depotOf(ctx, snapshots)), replacesAll: true, secrets: { positions: JSON.stringify(snapshots) } };
  },
};
