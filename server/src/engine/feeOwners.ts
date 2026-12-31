// Which asset a fee was paid for. A fee in a coin belongs to the coin, one of a trade to what was bought (or sold). A fee
// for paying money in travels with that money, through transfers and exchanges of currencies, to what is bought with it:
// the oldest money is spent first. At a bank it mixes with salary and bills: there it ends, and so does what was not spent
// on an asset yet. That part stays with the money.
import { compareText, groupBy } from './lists';
import type { AutoTransferLink, EngineEntry } from './index';

export interface Place {
  accountId: string;
  assetId: string;
}

export interface FeeOwners {
  /** What it was paid for; the parts add up to at most 1, the rest belongs to the money. */
  owners: (Place & { part: number })[];
  /** Of a trade: already in the cost or the proceeds of this. Null: lost where it was paid. */
  inPriceOf: Place | null;
  /** Off the proceeds of a sale: no part of what something cost. */
  ofSale?: boolean;
}

interface Load {
  id: string;
  part: number;
}

/** Money that came in at once, with the fees paid for that. */
interface Lot {
  size: number;
  left: number;
  loads: Load[];
}

const DUST = 1e-9;

interface Facts {
  isMoney(assetId: string): boolean;
  isBank?(accountId: string): boolean;
  isKnown?(assetId: string): boolean;
}

/** By the id of the fee entry, or of the withdrawal for what was lost on its way to another account. */
export function feeOwners(entries: EngineEntry[], links: Pick<AutoTransferLink, 'outEntryId' | 'inEntryIds' | 'leftoverAs'>[], { isMoney, isBank = () => false, isKnown = () => true }: Facts): Map<string, FeeOwners> {
  const result = new Map<string, FeeOwners>();
  const lots = new Map<string, Lot[]>();
  const placeOf = ({ accountId, assetId }: EngineEntry): Place => ({ accountId, assetId });
  const keyOf = ({ accountId, assetId }: Place) => `${accountId}|${assetId}`;

  const put = (place: Place, size: number, loads: Load[]) => {
    if (size <= DUST) return;
    const key = keyOf(place);
    const own = lots.get(key);
    const lot = { size, left: size, loads };
    if (own) own.push(lot);
    else lots.set(key, [lot]);
  };
  /** Spends the oldest money first; returns the fees that go with it. */
  const take = (place: Place, quantity: number): Load[] => {
    const own = lots.get(keyOf(place)) ?? [];
    const taken: Load[] = [];
    for (let rest = quantity; rest > DUST && own.length > 0; ) {
      const lot = own[0]!;
      const amount = Math.min(rest, lot.left);
      for (const { id, part } of lot.loads) taken.push({ id, part: (part * amount) / lot.size });
      rest -= amount;
      lot.left -= amount;
      if (lot.left <= DUST) own.shift();
    }
    return taken;
  };
  const give = (loads: Load[], places: Place[]) => {
    for (const { id, part } of loads) {
      const known = result.get(id) ?? { owners: [], inPriceOf: null };
      result.set(id, known);
      for (const place of places) {
        const same = known.owners.find((owner) => keyOf(owner) === keyOf(place));
        if (same) same.part += part / places.length;
        else known.owners.push({ ...place, part: part / places.length });
      }
    }
  };

  const linkOf = new Map(links.map((link) => [link.outEntryId, link]));
  /** Several withdrawals can pay one deposit together. */
  const cameWith = groupBy(
    links.flatMap((link) => link.inEntryIds.map((id) => ({ id, link }))),
    (item) => item.id,
  );
  /** What travels with a transfer, once its withdrawal was seen. */
  const onTheWay = new Map<string, Load[]>();
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  /** Where an asset lies: the fee for it can be paid somewhere else. */
  const homeOf = new Map(entries.map((entry) => [entry.assetId, entry.accountId]));

  /** A deposit may be booked before the withdrawal that paid it: that one goes first all the same. */
  const timeOf = (leg: EngineEntry) => {
    const arrived = (linkOf.get(leg.id)?.inEntryIds ?? []).map((id) => byId.get(id)?.time ?? leg.time);
    return [leg.time, ...arrived].sort(compareText)[0]!;
  };
  const rankOf = (legs: EngineEntry[]) => {
    if (legs.some((leg) => leg.kind === 'trade')) return 3;
    if (legs.some((leg) => linkOf.has(leg.id))) return 1;
    if (legs.some((leg) => cameWith.has(leg.id))) return 2;
    return legs.some((leg) => !leg.amount.startsWith('-')) ? 0 : 4;
  };
  const groups = [...groupBy(entries, (entry) => entry.groupId).values()]
    .map((legs) => ({ legs, time: legs.map(timeOf).sort(compareText)[0]!, rank: rankOf(legs) }))
    .sort((a, b) => compareText(a.time, b.time) || a.rank - b.rank || compareText(a.legs[0]!.id, b.legs[0]!.id));

  for (const { legs } of groups) {
    const fees = legs.filter((leg) => leg.kind === 'fee' && leg.amount.startsWith('-'));
    const others = legs.filter((leg) => !fees.includes(leg) && leg.kind !== 'internal' && Number(leg.amount) !== 0);
    const received = others.filter((leg) => !leg.amount.startsWith('-'));
    const given = others.filter((leg) => leg.amount.startsWith('-'));
    const isTrade = received.some((leg) => leg.kind === 'trade') && given.some((leg) => leg.kind === 'trade');
    const sizeOf = (leg: EngineEntry) => Math.abs(Number(leg.amount));

    if (isTrade) {
      const bought = received.filter((leg) => !isMoney(leg.assetId)).map(placeOf);
      const sold = given.filter((leg) => !isMoney(leg.assetId)).map(placeOf);
      const money = received.filter((leg) => isMoney(leg.assetId));
      // The fee of a sale, or of a change of money, comes out of what that brings in.
      const deducted = bought.length > 0 ? [] : fees.filter((fee) => money.some((leg) => leg.assetId === fee.assetId));
      const carried = [...given, ...fees.filter((fee) => !deducted.includes(fee))].filter((leg) => isMoney(leg.assetId)).flatMap((leg) => take(placeOf(leg), sizeOf(leg)));
      // Where the engine books it: into the cost of what arrives, or off the proceeds of what leaves for money.
      const inPriceOf = bought[0] ?? sold[0] ?? placeOf(given[0]!);
      for (const fee of fees) result.set(fee.id, { owners: [], inPriceOf, ofSale: bought.length === 0 && sold.length > 0 });
      const all = [...carried, ...fees.map(({ id }) => ({ id, part: 1 }))];
      if (bought.length > 0) give(all, bought);
      else if (sold.length > 0) give(all, sold);
      const travels = bought.length + sold.length > 0 ? [] : all;
      const kept = (leg: EngineEntry) => deducted.filter((fee) => fee.assetId === leg.assetId).reduce((sum, fee) => sum + sizeOf(fee), 0) / money.filter((item) => item.assetId === leg.assetId).length;
      for (const leg of money) put(placeOf(leg), sizeOf(leg) - kept(leg), travels.map((load) => ({ ...load, part: load.part / money.length })));
      continue;
    }

    // A fee in a coin was paid for the coin. One in money goes with the money that came in or was sent on.
    const paid: Load[] = [];
    for (const fee of fees) {
      result.set(fee.id, { owners: [], inPriceOf: null });
      // The bank says what it was for.
      if (fee.ofAsset && isKnown(fee.ofAsset)) give([{ id: fee.id, part: 1 }], [{ accountId: homeOf.get(fee.ofAsset) ?? fee.accountId, assetId: fee.ofAsset }]);
      else if (isMoney(fee.assetId)) paid.push({ id: fee.id, part: 1 });
      else give([{ id: fee.id, part: 1 }], [placeOf(fee)]);
    }
    let kept = fees.filter((fee) => isMoney(fee.assetId));
    for (const leg of given.filter((item) => isMoney(item.assetId))) {
      const link = linkOf.get(leg.id);
      const loads = take(placeOf(leg), sizeOf(leg));
      if (link) onTheWay.set(leg.id, [...loads, ...paid, ...(link.leftoverAs === 'fee' ? [{ id: leg.id, part: 1 }] : [])]);
    }
    for (const leg of received) {
      if (!isMoney(leg.assetId)) continue;
      const loads = (cameWith.get(leg.id) ?? []).flatMap(({ link }) => {
        const arrived = link.inEntryIds.reduce((sum, id) => sum + sizeOf(byId.get(id) ?? leg), 0);
        return (onTheWay.get(link.outEntryId) ?? []).map((load) => ({ ...load, part: (load.part * sizeOf(leg)) / arrived }));
      });
      const own = kept.filter((fee) => fee.assetId === leg.assetId);
      kept = kept.filter((fee) => !own.includes(fee));
      const size = sizeOf(leg) - own.reduce((sum, fee) => sum + sizeOf(fee), 0);
      put(placeOf(leg), size, isBank(leg.accountId) ? [] : [...loads, ...own.map(({ id }) => ({ id, part: 1 }))]);
    }
    for (const fee of kept) take(placeOf(fee), sizeOf(fee));
  }
  // What was lost on the way of money that is not spent yet belongs to where it lies now.
  for (const link of links) {
    const into = byId.get(link.inEntryIds[0]!);
    if (link.leftoverAs !== 'fee' || !into) continue;
    const spent = (result.get(link.outEntryId)?.owners ?? []).reduce((sum, owner) => sum + owner.part, 0);
    if (spent < 1 - DUST) give([{ id: link.outEntryId, part: 1 - spent }], [placeOf(into)]);
  }
  return result;
}
