// Entries that belong to one operation: all of one group, a transfer with both sides, a purchase with the deposit that
// paid it, and the small bookings of one day (rewards; what a futures position costs and brings).
import { isFuturesPosition, type Entry } from '@wealthview/shared';
import { compareText, groupBy } from './lists';
import { timeOf as entryTime } from './parsed';

/** A deposit that pays a trade is booked at most this long before or after it. */
const PAID_WITHIN_MS = 2 * 60_000;

interface Known {
  /** Its kind as the user corrected it. */
  kindOf(entry: Entry): Entry['kind'];
  /** The other sides of a matched transfer. */
  transferOf(entryId: string): string[];
  isMoney(assetId: string): boolean;
  /** 'futures': an account with the money of futures contracts. */
  accountKind(accountId: string): 'bank' | 'futures' | 'other';
}

const isOut = (entry: Entry) => entry.amount.startsWith('-');

/** Small bookings of one account and day are one operation. */
function dailyKey(legs: Entry[], known: Known): string | null {
  const { accountId, time } = legs[0]!;
  const kind = known.accountKind(accountId);
  const only = (...kinds: Entry['kind'][]) => legs.every((leg) => leg.accountId === accountId && kinds.includes(known.kindOf(leg)));
  const small =
    kind === 'futures'
      ? only('fee', 'adjustment', 'trade', 'income') && !legs.some((leg) => isFuturesPosition(leg.assetId))
      : kind === 'other' && only('income', 'fee') && legs.some((leg) => known.kindOf(leg) === 'income');
  return small ? `${accountId}|${time.slice(0, 10)}` : null;
}

/** `entries`: oldest first. The operations newest first, their entries too; one without any amount is left out. */
export function operationsOf(entries: readonly Entry[], known: Known): { time: string; entries: Entry[] }[] {
  const groups = [...groupBy([...entries], (entry) => entry.groupId).values()];
  const groupOf = new Map(groups.flatMap((legs, index) => legs.map((leg) => [leg.id, index] as const)));
  const parent = groups.map((_, index) => index);
  const root = (index: number): number => (parent[index] === index ? index : (parent[index] = root(parent[index]!)));
  const join = (a: number, b: number) => (parent[root(a)] = root(b));

  const daily = new Map<string, number>();
  /** Money that came in, by account, currency and amount after its fees. */
  const incoming = new Map<string, number[]>();
  const timeOf = (index: number) => entryTime(groups[index]!.at(-1)!);
  const sameStart = (deposit: number, purchase: number) => groups[purchase]![0]!.groupId.startsWith(groups[deposit]![0]!.groupId);
  /** With its fees: what is left of a deposit is what the purchase takes. */
  const moneyKey = (entry: Entry, legs: Entry[]) => {
    const fees = legs.filter((leg) => leg.kind === 'fee' && leg.assetId === entry.assetId).reduce((sum, leg) => sum + Number(leg.amount), 0);
    return `${entry.accountId}|${entry.assetId}|${Math.abs(Number(entry.amount) + fees).toFixed(4)}`;
  };
  groups.forEach((legs, index) => {
    const key = dailyKey(legs, known);
    if (key !== null) {
      const first = daily.get(key);
      if (first === undefined) daily.set(key, index);
      else join(index, first);
      return;
    }
    // What a coin was sold for pays no other purchase: only money that came in, or was changed, does.
    const pays = !legs.some((leg) => leg.kind === 'trade' && !known.isMoney(leg.assetId));
    for (const leg of legs) {
      const others = known.transferOf(leg.id);
      // One withdrawal that paid several deposits stays a row of its own.
      if (others.length === 1 && known.transferOf(others[0]!).length === 1 && groupOf.has(others[0]!)) join(index, groupOf.get(others[0]!)!);
      if (!pays || isOut(leg) || leg.kind === 'fee' || !known.isMoney(leg.assetId)) continue;
      const paid = moneyKey(leg, legs);
      incoming.set(paid, [...(incoming.get(paid) ?? []), index]);
    }
  });
  groups.forEach((legs, index) => {
    if (dailyKey(legs, known) !== null) return;
    const given = legs.filter((leg) => leg.kind === 'trade' && isOut(leg) && known.isMoney(leg.assetId));
    if (given.length !== 1) return;
    const options = incoming.get(moneyKey(given[0]!, legs)) ?? [];
    const near = options
      .filter((other) => root(other) !== root(index) && Math.abs(timeOf(other) - timeOf(index)) <= PAID_WITHIN_MS)
      // Two savings plans of one day can have the same time and amount: the id of the broker's purchase starts like its deposit's.
      .sort((a, b) => Math.abs(timeOf(a) - timeOf(index)) - Math.abs(timeOf(b) - timeOf(index)) || Number(sameStart(b, index)) - Number(sameStart(a, index)))[0];
    if (near === undefined) return;
    join(near, index);
    options.splice(options.indexOf(near), 1);
  });

  return [...groupBy(groups.flatMap((legs, index) => legs.map((leg) => ({ leg, key: String(root(index)) }))), (item) => item.key).values()]
    .map((items) => {
      const own = items.map((item) => item.leg).sort((a, b) => compareText(b.time, a.time) || compareText(b.id, a.id));
      // A bank may name the day only: the trade tells when it was.
      return { time: (own.find((leg) => leg.kind === 'trade') ?? own[0]!).time, entries: own };
    })
    .filter((operation) => operation.entries.some((leg) => Number(leg.amount) !== 0))
    .sort((a, b) => compareText(b.time, a.time) || compareText(b.entries[0]!.id, a.entries[0]!.id));
}
