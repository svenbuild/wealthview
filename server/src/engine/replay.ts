// Replay of all entries in time order (DESIGN.md 2.5): builds steps, books them on the ledger, writes daily positions,
// realized events and flows. Money is in the display currency of the run; "M" is a market value.
import Big from 'big.js';
import {
  DAY_MS,
  DISPLAY_CURRENCIES,
  TRANSIT_ACCOUNT_ID,
  dayRange,
  isBankAccount,
  type DailyFlow,
  type DailyPosition,
  type EntryKind,
  type FeeKind,
  type FlowKind,
  type RealizedEvent,
  type TransferLink,
} from '@wealthview/shared';
import { Ledger } from './costBasis';
import type { EngineEntry, EngineInput, EnginePrice, EngineResult, OversoldAccount, UnbalancedInternalGroup } from './index';
import { compareText, groupBy } from './lists';
import { addRow, compareLines, emptyPositions, firstDays, unpackPositions, type HeldLine } from './positions';
import { PriceBook, priceSeries } from './prices';
import { dailyReturns, MATERIAL_VALUE } from './returns';
import { tradeSides, tradeValue, type Move } from './tradeValue';
import { matchTransfers, type MatchedTransfer, type TransferMatch } from './transfers';

/** Same time: inflows first, then what a bank sends elsewhere, trade and internal groups, then outflows (DESIGN.md 2.5). */
const INFLOW = 0;
const BANK = 1;
const GROUP = 2;
const OUTFLOW = 3;

type Step =
  /** `feeOf`: what the rest of the entry's group says a fee was for. */
  | { type: 'single'; entry: EngineEntry; feeOf: FeeKind | null }
  | { type: 'trade'; principal: EngineEntry[]; fees: EngineEntry[] }
  | { type: 'internal'; legs: EngineEntry[] }
  | { type: 'transferOut'; transfer: MatchedTransfer }
  | { type: 'transferIn'; transfer: MatchedTransfer; entry: EngineEntry };

interface ScheduledStep {
  step: Step;
  time: number;
  day: string;
  rank: number;
  /** Smallest entry id of the step: the last sort key. */
  id: string;
}

export interface ReplayObserver {
  /** Called once before any step, with the ledger the run starts from (not empty when it goes on from the run before). */
  start?(ledger: Ledger): void;
  /** Called before every step with its time (ms): the ledger holds everything booked before it (tax year end). */
  beforeStep?(time: number, ledger: Ledger): void;
  /** Called after every step (tests check ledger invariants here). */
  afterStep?(ledger: Ledger): void;
}

const parsed = new WeakMap<EngineEntry, { amount: Big; time: number }>();
/** Amount and time of an entry, parsed once (a Big never changes). */
function parse(entry: EngineEntry): { amount: Big; time: number } {
  let values = parsed.get(entry);
  if (!values) parsed.set(entry, (values = { amount: new Big(entry.amount), time: Date.parse(entry.time) }));
  return values;
}
const amountOf = (entry: EngineEntry) => parse(entry).amount;
const timeOf = (entry: EngineEntry) => parse(entry).time;

const dayNames = new Map<number, string>();
/** UTC day of a time (ms). Entries share a few thousand days, and making one from a Date is slow. */
function dayOf(time: number): string {
  const number = Math.floor(time / DAY_MS);
  let name = dayNames.get(number);
  if (name === undefined) {
    name = new Date(time).toISOString().slice(0, 10);
    if (dayNames.size > 50_000) dayNames.clear();
    dayNames.set(number, name);
  }
  return name;
}

/** What a run does before it looks at prices: the same for every display currency. */
interface Plan {
  today: string;
  userLinks: TransferLink[];
  match: TransferMatch;
  steps: ScheduledStep[];
}

const plans = new WeakMap<EngineEntry[], Plan>();

/** The plan for the input, made once for the same list of entries (the runs of both currencies share it). */
function planFor({ entries: all, today, userLinks, places }: Pick<EngineInput, 'entries' | 'today' | 'userLinks' | 'places'>): Plan {
  const known = plans.get(all);
  if (known && known.today === today && sameItems(known.userLinks, userLinks, (a, b) => a.outEntryId === b.outEntryId && a.inEntryId === b.inEntryId && a.state === b.state)) return known;
  const entries = all.filter((entry) => !amountOf(entry).eq(0) && dayOf(timeOf(entry)) <= today);
  const match = matchTransfers(entries, userLinks, places);
  const plan: Plan = { today, userLinks, match, steps: scheduleSteps(entries, match.transfers) };
  plans.set(all, plan);
  return plan;
}

/** The transfers between own accounts a run with this input finds. */
export const transfersOf = (input: Parameters<typeof planFor>[0]): MatchedTransfer[] => planFor(input).match.transfers;

const sameItems = <T>(a: T[], b: T[], same: (a: T, b: T) => boolean) => a === b || (a.length === b.length && a.every((item, index) => item === b[index] || same(item, b[index]!)));

// ---- Going on from the run before ----

/** Everything the replay carries from day to day, as it was before the first step of `day`. Never changed. */
interface Checkpoint {
  day: string;
  /** Days since the first one. */
  index: number;
  next: number;
  ledger: Ledger;
  oversold: Map<string, OversoldAccount & { excess: Big }>;
  incompleteAssets: Set<string>;
  unknownBasis: Set<string>;
  inTransit: Map<string, InTransit>;
  unpricedBefore: Set<string>;
  realized: number;
  flows: number;
  unbalanced: number;
}

/**
 * Per matched transfer: the quantity in transit, and the shortfall the oversold sender could not send (it arrives at
 * cost 0, like the excess of an oversold sale). `open`: its deposits not booked yet.
 */
interface InTransit {
  quantity: Big;
  shortfall: Big;
  open: number;
}

export interface ReplayState {
  /** The day this run started at, when it went on from the run before. */
  resumedAt: string | null;
  today: string;
  steps: ScheduledStep[];
  prices: EnginePrice[];
  /** Ids the booking rules ask for: fiat assets, wallet and bank accounts. */
  kinds: string;
  checkpoints: Checkpoint[];
  totals: { day: string; value: number; flow: number }[];
  distortedDays: Set<string>;
}

/** A checkpoint this often, and one for each of the last days: a run without news starts at today. */
const CHECKPOINT_DAYS = 32;
const LAST_DAYS = 3;

/** Everything of an entry the replay reads (its transfer is compared on its own). */
const sameEntry = (a: EngineEntry, b: EngineEntry) =>
  a === b ||
  (a.id === b.id &&
    a.accountId === b.accountId &&
    a.assetId === b.assetId &&
    a.time === b.time &&
    a.groupId === b.groupId &&
    a.kind === b.kind &&
    a.amount === b.amount &&
    a.quoteChf === b.quoteChf &&
    a.chfValueOverride === b.chfValueOverride);
const sameEntries = (a: EngineEntry[], b: EngineEntry[]) => sameItems(a, b, sameEntry);

const sameTransfer = (a: MatchedTransfer, b: MatchedTransfer) =>
  a === b ||
  (sameEntry(a.out, b.out) &&
    sameEntries(a.ins, b.ins) &&
    a.leftoverAs === b.leftoverAs &&
    a.fromBank === b.fromBank &&
    a.leftover.eq(b.leftover) &&
    a.received.size === b.received.size &&
    [...a.received].every(([id, quantity]) => b.received.get(id)?.eq(quantity)));

function sameStep(a: ScheduledStep, b: ScheduledStep): boolean {
  if (a === b) return true;
  if (a.time !== b.time) return false;
  const [x, y] = [a.step, b.step];
  if (x.type === 'single') return y.type === 'single' && x.feeOf === y.feeOf && sameEntry(x.entry, y.entry);
  if (x.type === 'trade') return y.type === 'trade' && sameEntries(x.principal, y.principal) && sameEntries(x.fees, y.fees);
  if (x.type === 'internal') return y.type === 'internal' && sameEntries(x.legs, y.legs);
  if (x.type === 'transferOut') return y.type === 'transferOut' && sameTransfer(x.transfer, y.transfer);
  return y.type === 'transferIn' && sameEntry(x.entry, y.entry) && sameTransfer(x.transfer, y.transfer);
}

const earliest = (days: (string | undefined)[]) => days.filter((day) => day !== undefined).sort(compareText)[0];

/** First day on which an asset has another price than before (prices hold until the next one); undefined when none has. */
function firstPriceChange(before: EnginePrice[], after: EnginePrice[]): string | undefined {
  if (before === after) return undefined;
  const [old, now] = [priceSeries(before), priceSeries(after)];
  return earliest(
    [...new Set([...old.keys(), ...now.keys()])].map((assetId) => {
      const [a, b] = [old.get(assetId), now.get(assetId)];
      if (!a || !b) return (a ?? b)!.days[0];
      let index = 0;
      while (index < a.days.length && a.days[index] === b.days[index] && a.prices[index] === b.prices[index]) index++;
      return earliest([a.days[index], b.days[index]]);
    }),
  );
}

/** The newest checkpoint of the run before that nothing changed for; null when there is none. */
function resumePoint(state: ReplayState | undefined, input: EngineInput, steps: ScheduledStep[], kinds: string): Checkpoint | null {
  // The first step decides which days there are.
  if (!state || state.kinds !== kinds || steps.length === 0 || state.steps[0]?.day !== steps[0]!.day) return null;
  let index = 0;
  while (index < steps.length && index < state.steps.length && sameStep(state.steps[index]!, steps[index]!)) index++;
  // Both runs' last days: they were valued with the latest prices, any other day with its daily price.
  const changed = earliest([state.today, input.today, steps[index]?.day, state.steps[index]?.day, firstPriceChange(state.prices, input.prices)])!;
  return state.checkpoints.findLast((checkpoint) => checkpoint.day <= changed) ?? null;
}

export function replay(input: EngineInput, observer: ReplayObserver = {}, previous?: EngineResult): EngineResult {
  const { currency, today } = input;
  const { match, steps } = planFor(input);

  const fiat = new Set<string>([...DISPLAY_CURRENCIES, ...input.assets.filter((asset) => asset.kind === 'fiat').map((asset) => asset.id)]);
  const walletAccounts = new Set(input.accounts.filter((account) => account.type === 'wallet').map((account) => account.id));
  const bankAccounts = new Set(input.accounts.filter(isBankAccount).map((account) => account.id));
  const kinds = [...[...fiat].sort(), '|', ...[...walletAccounts].sort(), '|', ...[...bankAccounts].sort()].join(' ');
  const state = previous?.currency === currency ? previous.state : undefined;
  const from = resumePoint(state, input, steps, kinds);
  /** Days of the run before that are taken over. */
  const kept = (days: Iterable<string>) => (from ? [...days].filter((item) => item < from.day) : []);
  const ledger = from ? from.ledger.copy() : new Ledger({ accounts: bankAccounts, assets: fiat });
  const prices = new PriceBook(currency, today, input.prices, input.latest);

  const table = from ? firstDays(previous!.table!, from.day) : emptyPositions();
  const realized: RealizedEvent[] = from ? previous!.realized.slice(0, from.realized) : [];
  const flows: DailyFlow[] = from ? previous!.flows.slice(0, from.flows) : [];
  const oversold = copyValues(from?.oversold);
  const unbalancedInternalGroups: UnbalancedInternalGroup[] = from ? previous!.meta.unbalancedInternalGroups.slice(0, from.unbalanced) : [];
  const incompleteAssets = new Set<string>(from?.incompleteAssets);
  const incompleteDays = new Set<string>(from ? kept(previous!.meta.incompleteDays) : []);
  /**
   * Days whose Modified Dietz return is distorted because V (priced holdings only) moves without a matching flow:
   * priced value traded into an unpriced asset, an unvalued trade, an exact-valued flow of an unpriced asset,
   * coins of unknown origin arriving, or a held asset getting its first price.
   */
  const distortedDays = new Set<string>(from ? kept(state!.distortedDays) : []);
  /**
   * Assets held with an unknown basis: they came in from outside without a value, from an oversold sender, or from an
   * unvalued swap of such an asset. V never saw what they were worth (unlike a free airdrop). Cleared when the asset's
   * whole holding is gone.
   */
  const unknownBasis = new Set<string>(from?.unknownBasis);
  /** By the withdrawal of the transfer, from its booking until its last deposit is booked. */
  const inTransit = copyValues(from?.inTransit);
  let day = '';
  /** Time of the step being booked; realized events carry it, so they land on the day of their booking. */
  let stepTime = '';

  // ---- Valuation ----

  /** M = |quantity| x price of the current day; null when the asset has no price. */
  const marketValue = (assetId: string, quantity: Big): number | null => {
    const price = prices.price(assetId);
    return price === null ? null : price * Number(quantity.abs());
  };
  /** An exact CHF amount (quoteChf, chfValueOverride) in the display currency, at the CHF price of the current day. */
  const fromChf = (chf: number | null): number | null => {
    if (chf === null) return null;
    const rate = prices.price('CHF');
    return rate === null ? null : chf * rate;
  };
  const exactValue = (entry: EngineEntry) => fromChf(entry.chfValueOverride ?? entry.quoteChf);
  /** Marks the P/L of an asset and the current day incomplete (a booking without a value). */
  const unvalued = (assetId: string) => {
    incompleteAssets.add(assetId);
    incompleteDays.add(day);
  };

  // ---- Bookings ----

  const flow = (entry: EngineEntry, kind: FlowKind, quantity: Big, value: number | null) => {
    flows.push({ currency, day, accountId: entry.accountId, assetId: entry.assetId, entryId: entry.id, kind, quantity: quantity.abs().toFixed(), value });
  };
  const acquire = (entry: EngineEntry, quantity: Big, cost: number) => {
    ledger.acquire(entry.accountId, entry.assetId, quantity.abs(), cost);
  };
  /** Disposes at average cost and records the realized event; proceeds null = at cost (no P/L). `fee`: it is lost. Returns the cost. */
  const dispose = (entry: EngineEntry, quantity: Big, proceedsOrAtCost: number | null, fee = entry.kind === 'fee' && proceedsOrAtCost === 0) => {
    const { cost, excess } = ledger.dispose(entry.accountId, entry.assetId, quantity.abs(), prices.price(entry.assetId) ?? 0);
    const proceeds = proceedsOrAtCost ?? cost;
    realized.push({
      fee,
      currency,
      entryGroup: entry.groupId,
      time: stepTime,
      accountId: entry.accountId,
      assetId: entry.assetId,
      quantity: quantity.abs().toFixed(),
      proceeds,
      cost,
      pnl: proceeds - cost,
    });
    reportOversold(entry, excess);
    if (ledger.poolQuantity(entry.assetId).eq(0)) unknownBasis.delete(entry.assetId);
    // The oversold excess is in the flow or the proceeds, but was never in V (a fee has neither). Without a price,
    // the proceeds tell what it was worth.
    const excessValue =
      entry.kind === 'fee' || excess.lte(0) ? null : (marketValue(entry.assetId, excess) ?? (proceeds * Number(excess)) / Number(quantity.abs()));
    if (excessValue !== null && excessValue >= MATERIAL_VALUE) distortedDays.add(day);
    return cost;
  };
  const reportOversold = (entry: EngineEntry, excess: Big) => {
    if (excess.lte(0)) return;
    const key = `${entry.accountId}|${entry.assetId}`;
    const known = oversold.get(key);
    if (known) known.excess = known.excess.plus(excess);
    else oversold.set(key, { accountId: entry.accountId, assetId: entry.assetId, quantity: '', firstTime: entry.time, firstEntryId: entry.id, excess });
  };

  /** Deposit, withdrawal or adjustment: an external flow at market value (or the exact value if known). */
  const bookExternal = (entry: EngineEntry, quantity: Big, value: number | null) => {
    if (value === null) {
      unvalued(entry.assetId);
      if (quantity.gt(0)) unknownBasis.add(entry.assetId);
    }
    // An exact value on an asset without a price: the flow counts, but V does not see the coins.
    else if (prices.price(entry.assetId) === null) distortedDays.add(day);
    if (quantity.gt(0)) {
      acquire(entry, quantity, value ?? 0);
      flow(entry, 'deposit', quantity, value);
    } else {
      dispose(entry, quantity, value ?? 0);
      flow(entry, 'withdrawal', quantity, value === null ? null : -value);
    }
  };

  const bookSingle = (entry: EngineEntry, feeOf: FeeKind | null) => {
    const quantity = amountOf(entry);
    const value = exactValue(entry) ?? marketValue(entry.assetId, quantity);
    if (entry.kind === 'income' && quantity.gt(0)) {
      if (value === null) unvalued(entry.assetId);
      acquire(entry, quantity, value ?? 0);
      flow(entry, 'income', quantity, value);
    } else if (entry.kind === 'fee' && quantity.lt(0)) {
      // The coins leave for nothing, so their cost is realized as a loss.
      if (value === null) unvalued(entry.assetId);
      dispose(entry, quantity, 0);
      const { accountId } = entry;
      const place = bankAccounts.has(accountId) ? 'fee_bank' : walletAccounts.has(accountId) ? 'fee_network' : null;
      flow(entry, feeOf === 'fee_trade' ? feeOf : (place ?? feeOf ?? 'fee_trade'), quantity, value);
    } else {
      // deposit, withdrawal, adjustment, an unmatched transfer_in/out, and legs whose sign does not fit their kind.
      bookExternal(entry, quantity, value);
      // A trade leg here belongs to a group without the other side: booked as adjustment, P/L marked incomplete.
      if (entry.kind === 'trade') unvalued(entry.assetId);
    }
  };

  const bookTrade = (principal: EngineEntry[], fees: EngineEntry[]) => {
    const sides = tradeSides(principal, amountOf);
    const { moves, arriving, leaving } = sides;
    const value = (move: Move<EngineEntry>) => marketValue(move.leg.assetId, move.quantity);
    const feeValues = fees.map((leg) => marketValue(leg.assetId, amountOf(leg)));
    const feeTotal = feeValues.reduce<number>((sum, item) => sum + (item ?? 0), 0);
    const worth = tradeValue([...principal, ...fees], sides, { fromChf, marketValue, isFiat: (assetId) => fiat.has(assetId) });
    if (arriving.length === 0 || leaving.length === 0) {
      // Netting left one side only: what leaves is lost, what arrives is free (it carries the fees).
      const shares = split(arriving.map(value), feeTotal);
      arriving.forEach((move, index) => acquire(move.leg, move.quantity, shares[index]!));
      for (const move of leaving) dispose(move.leg, move.quantity, 0);
    } else if (worth === null) {
      // No value: what leaves goes at the cost it takes (no realized P/L), what arrives takes over that cost plus the
      // fees. The P/L of these assets and the day's return are incomplete.
      const inheritsUnknownBasis = leaving.some((move) => unknownBasis.has(move.leg.assetId));
      const carried = leaving.reduce((sum, move) => sum + dispose(move.leg, move.quantity, null), 0);
      const shares = split(arriving.map(value), carried + feeTotal);
      arriving.forEach((move, index) => acquire(move.leg, move.quantity, shares[index]!));
      if (inheritsUnknownBasis) for (const move of arriving) unknownBasis.add(move.leg.assetId);
      for (const move of moves) unvalued(move.leg.assetId);
      distortedDays.add(day);
    } else {
      // V misses value on one side: priced value went into an unpriced asset, or an unpriced asset that cost
      // something (so V lacked real value) turned into priced value. A free airdrop sold is a real gain.
      const unpricedLeavingWithCost = leaving.some(
        (move) =>
          value(move) === null &&
          (unknownBasis.has(move.leg.assetId) || ledger.costOf(move.leg.accountId, move.leg.assetId, move.quantity.abs()) > 0),
      );
      if (
        (arriving.some((move) => value(move) === null) && leaving.some((move) => value(move) !== null)) ||
        (unpricedLeavingWithCost && arriving.some((move) => value(move) !== null))
      ) {
        distortedDays.add(day);
      }
      // Received first, so a fee in the received currency never hits an empty pool.
      // Each fee counts once: capitalized into a bought asset, or deducted from the proceeds of a sale.
      const receivedFiat = arriving.every((move) => fiat.has(move.leg.assetId));
      const receivedShares = split(arriving.map(value), receivedFiat ? worth : worth + feeTotal);
      const givenShares = split(leaving.map(value), receivedFiat ? worth - feeTotal : worth);
      arriving.forEach((move, index) => acquire(move.leg, move.quantity, receivedShares[index]!));
      leaving.forEach((move, index) => dispose(move.leg, move.quantity, givenShares[index]!));
    }
    // A fee is sold for its value when something arrived to carry it, else it is simply lost.
    fees.forEach((leg, index) => {
      const feeValue = feeValues[index]!;
      if (feeValue === null) unvalued(leg.assetId);
      dispose(leg, amountOf(leg), arriving.length > 0 ? (feeValue ?? 0) : 0);
      flow(leg, 'fee_trade', amountOf(leg), feeValue);
    });
  };

  const bookInternal = (legs: EngineEntry[]) => {
    // Same-account move: no quantity or cost change. A residual per asset is booked like an adjustment and flagged.
    for (const [assetId, assetLegs] of groupBy(legs, (leg) => leg.assetId)) {
      const residual = assetLegs.reduce((sum, leg) => sum.plus(leg.amount), new Big(0));
      if (residual.eq(0)) continue;
      unbalancedInternalGroups.push({ groupId: assetLegs[0]!.groupId, assetId, residual: residual.toFixed() });
      // A single leg is the whole residual, so its exact value (if any) applies.
      const exact = assetLegs.length === 1 ? exactValue(assetLegs[0]!) : null;
      bookExternal(assetLegs[0]!, residual, exact ?? marketValue(assetId, residual));
    }
  };

  const bookTransferOut = (transfer: MatchedTransfer) => {
    const { out, leftover } = transfer;
    const sent = amountOf(out).abs();
    const linked = leftover.lt(0) ? sent : sent.minus(leftover);
    const excess = ledger.move(out.accountId, TRANSIT_ACCOUNT_ID, out.assetId, linked);
    reportOversold(out, excess);
    inTransit.set(out.id, { quantity: linked.minus(excess), shortfall: excess, open: transfer.ins.length });
    if (transfer.leftoverAs === 'fee') {
      const value = marketValue(out.assetId, leftover);
      if (value === null) unvalued(out.assetId);
      dispose(out, leftover, 0, true);
      flow(out, !transfer.fromBank ? 'fee_network' : bankAccounts.has(transfer.ins[0]!.accountId) ? 'fee_bank' : 'fee_deposit', leftover, value);
    } else if (transfer.leftoverAs === 'withdrawal') {
      bookExternal(out, leftover.neg(), marketValue(out.assetId, leftover));
    }
  };

  const bookTransferIn = (transfer: MatchedTransfer, entry: EngineEntry) => {
    const state = inTransit.get(transfer.out.id)!;
    if (--state.open === 0) inTransit.delete(transfer.out.id);
    const smaller = (a: Big, b: Big) => (a.gt(b) ? b : a);
    // A deposit that several withdrawals paid together arrives in shares, one per withdrawal.
    let rest = transfer.received.get(entry.id)!;
    const moved = smaller(rest, state.quantity);
    ledger.move(TRANSIT_ACCOUNT_ID, entry.accountId, entry.assetId, moved);
    state.quantity = state.quantity.minus(moved);
    rest = rest.minus(moved);
    // What the oversold sender could not send arrives at cost 0 (coins of unknown origin, no flow).
    const unknown = smaller(rest, state.shortfall);
    if (unknown.gt(0)) {
      acquire(entry, unknown, 0);
      const unknownValue = marketValue(entry.assetId, unknown);
      if (unknownValue === null) unknownBasis.add(entry.assetId);
      else if (unknownValue >= MATERIAL_VALUE) distortedDays.add(day);
    }
    state.shortfall = state.shortfall.minus(unknown);
    rest = rest.minus(unknown);
    // More arrived than was sent (a confirmed pair): the rest is an external deposit.
    if (rest.gt(0)) bookExternal(entry, rest, marketValue(entry.assetId, rest));
  };

  const book = (step: Step) => {
    switch (step.type) {
      case 'single':
        return bookSingle(step.entry, step.feeOf);
      case 'trade':
        return bookTrade(step.principal, step.fees);
      case 'internal':
        return bookInternal(step.legs);
      case 'transferOut':
        return bookTransferOut(step.transfer);
      case 'transferIn':
        return bookTransferIn(step.transfer, step.entry);
    }
  };

  // ---- Day loop ----

  /** A holding with what stays the same until the next booking; `value` is the one of the current day. */
  interface Holding {
    quantity: Big;
    line: HeldLine;
    amount: number;
    cost: number;
    value: number;
  }
  const holdingOf = (accountId: string, assetId: string, quantity: Big): Holding => {
    const amount = Number(quantity);
    return { quantity, line: { accountId, assetId, quantity: quantity.toFixed() }, amount, cost: ledger.averageCost(assetId) * amount, value: NaN };
  };
  /** The holdings in the ledger's order (the day's value is added up in it), in the table's, and by asset. */
  let holdings: Holding[] = [];
  let ordered: Holding[] = [];
  let byAsset = new Map<string, Holding[]>();
  let held = -1;
  /** Brings the holdings up to the ledger: only assets with a booking since the day before have changed. */
  const readHoldings = () => {
    for (const assetId of ledger.touched) {
      for (const holding of byAsset.get(assetId) ?? []) {
        const { accountId } = holding.line;
        const quantity = ledger.quantity(accountId, assetId);
        if (quantity === holding.quantity) holding.cost = ledger.averageCost(assetId) * holding.amount;
        else Object.assign(holding, holdingOf(accountId, assetId, quantity));
      }
    }
    ledger.touched.clear();
    if (ledger.held === held) return;
    held = ledger.held;
    const before = new Map(holdings.map((holding) => [`${holding.line.accountId}|${holding.line.assetId}`, holding]));
    holdings = [...ledger.positions()].map(({ accountId, assetId, quantity }) => before.get(`${accountId}|${assetId}`) ?? holdingOf(accountId, assetId, quantity));
    ordered = [...holdings].sort((a, b) => compareLines(a.line, b.line));
    byAsset = groupBy(holdings, (holding) => holding.line.assetId);
  };
  observer.start?.(ledger);
  const totals = from ? state!.totals.slice(0, from.index) : [];
  /** Assets held without a price at the end of the previous day. */
  let unpricedBefore = from?.unpricedBefore ?? new Set<string>();
  let next = from?.next ?? 0;
  const days = steps[0] ? dayRange(steps[0].day, today) : [];
  const keepsCheckpoint = (index: number) => index % CHECKPOINT_DAYS === 0 || index >= days.length - LAST_DAYS;
  const checkpoints = from ? state!.checkpoints.filter((checkpoint) => checkpoint.day < from.day && keepsCheckpoint(checkpoint.index)) : [];
  for (let index = from?.index ?? 0; index < days.length; index++) {
    day = days[index]!;
    if (keepsCheckpoint(index)) {
      checkpoints.push({
        day,
        index,
        next,
        ledger: ledger.copy(),
        oversold: copyValues(oversold),
        incompleteAssets: new Set(incompleteAssets),
        unknownBasis: new Set(unknownBasis),
        inTransit: copyValues(inTransit),
        unpricedBefore,
        realized: realized.length,
        flows: flows.length,
        unbalanced: unbalancedInternalGroups.length,
      });
    }
    prices.setDay(day);
    // An asset held without a price yesterday that has one today: V jumps (or a sale or withdrawal of it counts a
    // value V never had).
    for (const assetId of unpricedBefore) {
      const firstValue = marketValue(assetId, ledger.poolQuantity(assetId));
      if (firstValue !== null && firstValue >= MATERIAL_VALUE) distortedDays.add(day);
    }
    const firstFlow = flows.length;
    for (; next < steps.length && steps[next]!.day === day; next++) {
      stepTime = new Date(steps[next]!.time).toISOString();
      observer.beforeStep?.(steps[next]!.time, ledger);
      book(steps[next]!.step);
      observer.afterStep?.(ledger);
    }

    let value = 0;
    const unpriced = new Set<string>();
    readHoldings();
    for (const holding of holdings) {
      const { assetId } = holding.line;
      const price = prices.price(assetId);
      if (price === null) {
        holding.value = NaN;
        incompleteAssets.add(assetId);
        incompleteDays.add(day);
        unpriced.add(assetId);
      } else {
        holding.value = price * holding.amount;
        value += holding.value;
      }
    }
    for (const holding of ordered) addRow(table, day, holding.line, holding.value, holding.cost);
    let external = 0;
    for (let index = firstFlow; index < flows.length; index++) {
      const item = flows[index]!;
      if (item.kind === 'deposit' || item.kind === 'withdrawal') external += item.value ?? 0;
    }
    totals.push({ day, value, flow: external });
    unpricedBefore = unpriced;
  }

  let rows: DailyPosition[] | null = null;
  return {
    currency,
    get positions() {
      return (rows ??= unpackPositions(table, currency));
    },
    table,
    realized,
    flows,
    meta: {
      autoLinks: match.autoLinks,
      reviewCandidates: match.reviewCandidates,
      oversold: [...oversold.values()]
        .map(({ excess, ...item }) => ({ ...item, quantity: excess.toFixed() }))
        .sort((a, b) => compareText(a.firstTime, b.firstTime) || compareText(a.accountId, b.accountId) || compareText(a.assetId, b.assetId)),
      incompleteAssets: [...incompleteAssets].sort(),
      incompleteDays: [...incompleteDays].sort(),
      // Unpriced holdings are left out of V here; such days are listed in incompleteDays instead.
      invalidReturnDays: [
        ...new Set([
          ...dailyReturns(totals)
            .filter((item) => item.r === null)
            .map((item) => item.day),
          ...distortedDays,
        ]),
      ].sort(),
      unbalancedInternalGroups,
    },
    state: { resumedAt: from?.day ?? null, today, steps, prices: input.prices, kinds, checkpoints, totals, distortedDays },
  };
}

/** A map with copies of the values, which the replay changes in place. */
function copyValues<T extends object>(map: Map<string, T> | undefined): Map<string, T> {
  return new Map([...(map ?? [])].map(([key, value]) => [key, { ...value }]));
}

/**
 * Splits a total across legs by market value share; equal shares when no leg is priced. When only some legs are
 * priced, they get their market value and the unpriced legs share the rest (if the total leaves any).
 */
function split(values: (number | null)[], total: number): number[] {
  const priced = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const unpriced = values.filter((value) => value === null).length;
  if (unpriced > 0 && priced < total) return values.map((value) => value ?? (total - priced) / unpriced);
  if (priced > 0) return values.map((value) => (total * (value ?? 0)) / priced);
  return values.map(() => total / values.length);
}

/** What a fee was for, by the entry it was booked with. */
const FEE_OF: Partial<Record<EntryKind, FeeKind>> = { trade: 'fee_trade', deposit: 'fee_deposit', withdrawal: 'fee_withdrawal', income: 'fee_staking' };

/** Turns entries and matched transfers into replay steps, sorted by time, rank and entry id. */
function scheduleSteps(entries: EngineEntry[], transfers: MatchedTransfer[]): ScheduledStep[] {
  const steps: ScheduledStep[] = [];
  const add = (step: Step, legs: EngineEntry[], rank: number, time = Math.min(...legs.map(timeOf))) => {
    const id = legs.length === 1 ? legs[0]!.id : legs.map((leg) => leg.id).sort(compareText)[0]!;
    steps.push({ step, time, day: dayOf(time), rank, id });
  };
  const feeOf = new Map<string, FeeKind>();
  for (const { groupId, kind } of entries) {
    const known = FEE_OF[kind];
    if (known && feeOf.get(groupId) !== 'fee_trade') feeOf.set(groupId, known);
  }
  const single = (entry: EngineEntry) =>
    add({ type: 'single', entry, feeOf: feeOf.get(entry.groupId) ?? null }, [entry], amountOf(entry).gt(0) ? INFLOW : OUTFLOW);

  // A matched transfer is one step at the out time; a deposit that is not later than out is moved in the same step.
  const linked = new Set<string>();
  for (const transfer of transfers) {
    const outTime = timeOf(transfer.out);
    const firstIn = Math.min(...transfer.ins.map(timeOf));
    // A bank may name its withdrawal later than the money arrived, or at the same second in which it was spent there: both
    // at the earlier time, before what was paid with it.
    if (transfer.fromBank && firstIn <= outTime) {
      add({ type: 'transferOut', transfer }, [transfer.out], BANK, firstIn);
      for (const entry of transfer.ins) add({ type: 'transferIn', transfer, entry }, [transfer.out], BANK, firstIn);
      for (const entry of [transfer.out, ...transfer.ins]) linked.add(entry.id);
      continue;
    }
    add({ type: 'transferOut', transfer }, [transfer.out], OUTFLOW);
    for (const entry of transfer.ins) {
      const inTime = timeOf(entry);
      // Same time and rank as the out step, sorted right after it: the out leg always comes first.
      if (inTime <= outTime) add({ type: 'transferIn', transfer, entry }, [transfer.out], OUTFLOW, outTime);
      else add({ type: 'transferIn', transfer, entry }, [entry], INFLOW);
    }
    for (const entry of [transfer.out, ...transfer.ins]) linked.add(entry.id);
  }

  const groups = groupBy(
    entries.filter((entry) => !linked.has(entry.id)),
    (entry) => entry.groupId,
  );
  for (const legs of groups.values()) {
    // Most groups are one entry (a reward, a deposit).
    if (legs.length === 1 && legs[0]!.kind !== 'internal') {
      single(legs[0]!);
      continue;
    }
    const trades = legs.filter((leg) => leg.kind === 'trade');
    const received = trades.filter((leg) => amountOf(leg).gt(0));
    const given = trades.filter((leg) => amountOf(leg).lt(0));
    const isTrade = received.length > 0 && given.length > 0;
    const fees = isTrade ? legs.filter((leg) => leg.kind === 'fee' && amountOf(leg).lt(0)) : [];
    const internal = legs.filter((leg) => leg.kind === 'internal');
    if (isTrade) add({ type: 'trade', principal: [...byId(given), ...byId(received)], fees: byId(fees) }, [...trades, ...fees], GROUP);
    if (internal.length > 0) add({ type: 'internal', legs: byId(internal) }, internal, GROUP);
    // Everything else is booked on its own, including trade legs of a one-sided group (then an adjustment).
    for (const leg of legs) {
      if ((isTrade && (trades.includes(leg) || fees.includes(leg))) || internal.includes(leg)) continue;
      single(leg);
    }
  }
  steps.sort((a, b) => a.time - b.time || a.rank - b.rank || compareText(a.id, b.id));
  return fundedFirst(steps);
}

/**
 * Among outflow steps at the same time, a step that takes from an account and asset that a same-time transfer pays
 * into runs after that transfer (A -> B and B -> C in one block). Otherwise the order stays as sorted.
 */
function fundedFirst(steps: ScheduledStep[]): ScheduledStep[] {
  const key = (entry: EngineEntry) => `${entry.accountId}|${entry.assetId}`;
  const takes = (unit: ScheduledStep[]) =>
    unit.flatMap(({ step }) => (step.type === 'transferOut' ? [key(step.transfer.out)] : step.type === 'single' ? [key(step.entry)] : []));
  const gives = (unit: ScheduledStep[]) => unit.flatMap(({ step }) => (step.type === 'transferIn' ? [key(step.entry)] : []));
  const result: ScheduledStep[] = [];
  for (let start = 0, end = 0; start < steps.length; start = end) {
    while (end < steps.length && steps[end]!.time === steps[start]!.time && steps[end]!.rank === steps[start]!.rank) end++;
    const run = steps.slice(start, end);
    if (run[0]!.rank !== OUTFLOW || run.length === 1) {
      result.push(...run);
      continue;
    }
    // A unit is a transfer out with the deposits it moves in the same step (they share its id), or a single step.
    const remaining = [...groupBy(run, (item) => item.id).values()];
    while (remaining.length > 0) {
      const ready = remaining.findIndex((unit) => !remaining.some((other) => other !== unit && gives(other).some((target) => takes(unit).includes(target))));
      result.push(...remaining.splice(Math.max(ready, 0), 1)[0]!);
    }
  }
  return result;
}

function byId(legs: EngineEntry[]): EngineEntry[] {
  return [...legs].sort((a, b) => compareText(a.id, b.id));
}
