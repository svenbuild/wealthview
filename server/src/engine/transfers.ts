// Transfer matcher (DESIGN.md 2.2): pairs a withdrawal with one or more deposits of the same asset in other accounts,
// or several withdrawals of one account with the one deposit they paid together.
// Order: confirmed user links, what a bank says about the other side, hash match, amount match. Auto matches are recomputed on every run, never stored.
import Big from 'big.js';
import { BANK_KINDS, TRANSIT_ACCOUNT_ID, type SourceKind, type TransferLink } from '@wealthview/shared';
import type { AccountPlaces, AutoTransferLink, EngineEntry, TransferCandidate } from './index';
import { compareText, groupBy } from './lists';
import { amountOf, sizeOf as size, timeOf as time } from './parsed';

const HOUR = 3_600_000;
/** A hash-matched deposit may be up to 1 h before the withdrawal (clock skew between sources). */
const HASH_SKEW = HOUR;
/** An amount-matched deposit arrives within 48 h after the withdrawal. */
const AMOUNT_WINDOW = 48 * HOUR;
/** A card payment and its other side: the bank names local time without a zone, and may book it a day later. */
const CARD_WINDOW = 48 * HOUR;
/** A transfer of a bank rests over a long weekend. */
const BANK_WINDOW = 120 * HOUR;
/** Fee of a card payment to an own account, at most (relatively more for small amounts). */
const CARD_FEE_SHARE = new Big('0.08');
/** Leftover tolerance: max(reported fee, 0.5 % of out). */
const TOLERANCE_SHARE = new Big('0.005');
/**
 * Withdrawals that paid one deposit together: sets of any size among at most 12 candidates of one account (smaller
 * than the deposit). With more candidates no group is guessed, since a second fitting set could not be ruled out quickly.
 */
export const GROUP_CANDIDATES = 12;

export interface MatchedTransfer {
  out: EngineEntry;
  ins: EngineEntry[];
  /**
   * Quantity this withdrawal moves into each deposit (by entry id): the whole deposit, or its share of a deposit that
   * several withdrawals paid together (the earlier ones in full, the last one the rest).
   */
  received: Map<string, Big>;
  method: 'confirmed' | 'bank' | 'hash' | 'amount';
  /** The withdrawal is one of a bank. */
  fromBank?: boolean;
  /** out minus what it moves in; negative when a confirmed pair received more than was sent. */
  leftover: Big;
  /** How the leftover is booked: network fee within the tolerance, else an external withdrawal. */
  leftoverAs: 'none' | 'fee' | 'withdrawal';
}

export interface TransferMatch {
  transfers: MatchedTransfer[];
  autoLinks: AutoTransferLink[];
  reviewCandidates: TransferCandidate[];
}

function isTransferOut(entry: EngineEntry): boolean {
  return (entry.kind === 'withdrawal' || entry.kind === 'transfer_out') && amountOf(entry).lt(0) && entry.accountId !== TRANSIT_ACCOUNT_ID;
}

function isTransferIn(entry: EngineEntry): boolean {
  return (entry.kind === 'deposit' || entry.kind === 'transfer_in') && amountOf(entry).gt(0) && entry.accountId !== TRANSIT_ACCOUNT_ID;
}

const totalSize = (items: { amount: string }[]) => items.reduce((sum, item) => sum.plus(size(item)), new Big(0));
const smaller = (a: Big, b: Big) => (a.gt(b) ? b : a);
const byTimeThenId = (a: EngineEntry, b: EngineEntry) => time(a) - time(b) || compareText(a.id, b.id);
const leftoverKind = (leftover: Big, limit: Big): MatchedTransfer['leftoverAs'] => (leftover.lte(0) ? 'none' : leftover.lte(limit) ? 'fee' : 'withdrawal');

/**
 * Every withdrawal of a group that paid one deposit is needed: without the smallest one the others do not cover the
 * deposit. The matcher, the stored links and the API apply this same rule.
 */
export function everyWithdrawalNeeded(groupOuts: { amount: string }[], into: { amount: string }): boolean {
  const smallest = groupOuts.map(size).reduce(smaller);
  return totalSize(groupOuts).minus(smallest).lt(size(into));
}

interface Hint {
  kind: string;
  card: string;
  account: string;
}
const hints = new WeakMap<EngineEntry, Hint>();
/** What a bank says about the other side of an entry (pairHint); null: nothing. */
function hintOf(entry: EngineEntry): Hint | null {
  if (!entry.pair) return null;
  let hint = hints.get(entry);
  if (!hint) {
    const [kind = '', card = '', account = ''] = entry.pair.split(':');
    hints.set(entry, (hint = { kind, card, account }));
  }
  return hint;
}

export function matchTransfers(entries: EngineEntry[], userLinks: TransferLink[], places: AccountPlaces = new Map()): TransferMatch {
  const outs = entries.filter(isTransferOut).sort(byTimeThenId);
  const ins = entries.filter(isTransferIn).sort(byTimeThenId);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const isBank = (entry: EngineEntry) => BANK_KINDS.has(places.get(entry.accountId)?.kind as SourceKind);
  const tolerance = toleranceOf(entries);

  const rejected = new Set(userLinks.filter((link) => link.state === 'rejected').map((link) => `${link.outEntryId}|${link.inEntryId}`));
  const isRejected = (out: EngineEntry, entry: EngineEntry) => rejected.size > 0 && rejected.has(`${out.id}|${entry.id}`);
  const couldPair = (out: EngineEntry, entry: EngineEntry) => out.assetId === entry.assetId && out.accountId !== entry.accountId;
  const fits = (out: EngineEntry, entry: EngineEntry) => couldPair(out, entry) && !isRejected(out, entry);

  /** Entries already linked, or held back for the review list. */
  const taken = new Set<string>();
  /** Withdrawals already linked (a withdrawal held for review may still be the answer to another question). */
  const linkedOuts = new Set<string>();
  /**
   * `work` with its answers kept until something new is taken (`taken` only grows): the group rules ask the same
   * questions about a transaction many times.
   */
  const remembered = <Args extends [EngineEntry, ...string[]], Result>(work: (...args: Args) => Result) => {
    const answers = new Map<string, { takenSize: number; result: Result }>();
    return (...args: Args): Result => {
      const key = [args[0].id, ...args.slice(1)].join('|');
      const kept = answers.get(key);
      if (kept && kept.takenSize === taken.size) return kept.result;
      const result = work(...args);
      answers.set(key, { takenSize: taken.size, result });
      return result;
    };
  };
  const transfers: MatchedTransfer[] = [];
  const reviewCandidates: TransferCandidate[] = [];
  const link = (out: EngineEntry, linked: EngineEntry[], method: MatchedTransfer['method'], limit = tolerance([out])) => {
    const leftover = size(out).minus(totalSize(linked));
    const received = new Map(linked.map((entry) => [entry.id, size(entry)]));
    transfers.push({ out, ins: linked, received, method, ...(isBank(out) ? { fromBank: true } : {}), leftover, leftoverAs: leftoverKind(leftover, limit) });
    for (const entry of [out, ...linked]) taken.add(entry.id);
    linkedOuts.add(out.id);
  };
  /**
   * Several withdrawals of one account that paid one deposit together: each moves its share, the earlier ones in full,
   * the last one the rest. The leftover of the whole group is a network fee within the group's tolerance.
   */
  const linkGroup = (groupOuts: EngineEntry[], into: EngineEntry, method: MatchedTransfer['method']) => {
    const sorted = [...groupOuts].sort(byTimeThenId);
    const groupKind = leftoverKind(totalSize(sorted).minus(size(into)), tolerance(sorted));
    let rest = size(into);
    sorted.forEach((out, index) => {
      const share = index === sorted.length - 1 ? rest : smaller(size(out), rest);
      rest = rest.minus(share);
      const leftover = size(out).minus(share);
      transfers.push({ out, ins: [into], received: new Map([[into.id, share]]), method, leftover, leftoverAs: leftover.lte(0) ? 'none' : groupKind });
    });
    for (const entry of [...sorted, into]) taken.add(entry.id);
    for (const out of sorted) linkedOuts.add(out.id);
  };
  const review = (out: EngineEntry, options: EngineEntry[]) => {
    reviewCandidates.push({ outEntryId: out.id, inEntryIds: options.map((entry) => entry.id).sort(compareText) });
    for (const entry of [out, ...options]) taken.add(entry.id);
  };
  const reviewGroup = (groupOuts: EngineEntry[], into: EngineEntry) => {
    const sorted = [...groupOuts].sort(byTimeThenId);
    reviewCandidates.push({ outEntryId: sorted[0]!.id, inEntryIds: [into.id], outEntryIds: sorted.map((entry) => entry.id) });
    for (const entry of [...sorted, into]) taken.add(entry.id);
  };
  /**
   * Sets of two or more withdrawals among `candidates` that may have paid `into` together (at most `limit`; two tell
   * one from several): from one account, every one of them needed, their sum at least the deposit and
   * the difference within their tolerance. Null when an account that could reach the deposit has too many candidates
   * to be sure. Whether a single withdrawal could have paid it instead is the caller's question.
   */
  const groupsFor = (into: EngineEntry, candidates: EngineEntry[], limit = 2): EngineEntry[][] | null => {
    const target = Number(size(into));
    // The search adds plain numbers; a set it finds is checked exactly. The slack only keeps rounding from losing one.
    const slack = target * 1e-9 + 1e-12;
    const fitting: EngineEntry[][] = [];
    for (const accountOuts of groupBy(candidates, (out) => out.accountId).values()) {
      // Only withdrawals smaller than the deposit can be needed members of a set (with one at least as large, the
      // others would not be needed). Largest first: a branch ends as soon as its set goes past the deposit or can no
      // longer reach it.
      const sorted = accountOuts.filter((out) => size(out).lt(size(into))).sort((a, b) => size(b).cmp(size(a)) || byTimeThenId(a, b));
      const amounts = sorted.map((out) => Number(size(out)));
      // after[i]: the sum of the candidates from i on (each smaller than the ones before it).
      const after = amounts.map(() => 0).concat(0);
      for (let index = amounts.length - 1; index >= 0; index--) after[index] = after[index + 1]! + amounts[index]!;
      if (after[0]! < target - slack) continue;
      // Too many to search: can't tell, unless the user rejected every one of them for this deposit.
      if (sorted.length > GROUP_CANDIDATES) {
        if (sorted.some((out) => fits(out, into))) return null;
        continue;
      }
      // No set may leave more than all candidates of the account together.
      const allowance = Number(tolerance(sorted)) + slack;
      const visit = (start: number, chosen: EngineEntry[], total: number) => {
        for (let index = start; index < sorted.length && fitting.length < limit; index++) {
          const sum = total + amounts[index]!;
          // The next ones are smaller: if even all of them together cannot reach the deposit, no later start can.
          if (sum + after[index + 1]! < target - slack) break;
          // (A sum too large for plain numbers is left to the exact check.)
          if (sum - target > allowance && Number.isFinite(sum)) continue;
          const next = [...chosen, sorted[index]!];
          // Only a set that reaches the deposit is checked exactly.
          if (next.length > 1 && sum >= target - slack) {
            const leftover = totalSize(next).minus(size(into));
            if (leftover.gte(0) && leftover.lte(tolerance(next)) && everyWithdrawalNeeded(next, into)) fitting.push(next);
          }
          // A set that already covers the deposit grows only by members that are not needed.
          if (sum < target + slack) visit(index + 1, next, sum);
        }
      };
      visit(0, [], 0);
    }
    return fitting;
  };

  // 1. Confirmed user links. A link whose entries are no longer a valid pair (kind or asset changed) is skipped.
  // A deposit confirmed with several withdrawals is a group when they come from one account and none of them is
  // confirmed with another deposit; otherwise its first link wins.
  const pairs = userLinks
    .filter((item) => item.state === 'confirmed')
    .sort((a, b) => compareText(a.outEntryId, b.outEntryId) || compareText(a.inEntryId, b.inEntryId))
    .flatMap((item) => {
      const out = byId.get(item.outEntryId);
      const entry = byId.get(item.inEntryId);
      return out && entry && isTransferOut(out) && isTransferIn(entry) && fits(out, entry) ? [{ out, in: entry }] : [];
    });
  const insOfOut = groupBy(pairs, (pair) => pair.out.id);
  const confirmed = new Map<string, EngineEntry[]>();
  for (const sameIn of groupBy(pairs, (pair) => pair.in.id).values()) {
    const groupOuts = sameIn.map((pair) => pair.out);
    const isGroup = groupOuts.length > 1 && groupOuts.every((out) => out.accountId === groupOuts[0]!.accountId && insOfOut.get(out.id)!.length === 1);
    if (isGroup) linkGroup(groupOuts, sameIn[0]!.in, 'confirmed');
    else confirmed.set(sameIn[0]!.out.id, [...(confirmed.get(sameIn[0]!.out.id) ?? []), sameIn[0]!.in]);
  }
  for (const out of outs) {
    const linked = confirmed.get(out.id);
    if (linked) link(out, linked.sort(byTimeThenId), 'confirmed');
  }

  // 2. What a bank says: the kind of the other source and the card it was paid with. The same amount comes
  // before one with a fee, then the closest in time. A bank entry matches in no other way: its amounts are everyday ones.
  const isMeant = (hint: ReturnType<typeof hintOf>, { accountId }: EngineEntry) => {
    const place = places.get(accountId);
    return (!hint?.kind || hint.kind === place?.kind) && (!hint?.account || hint.account === place?.externalId);
  };
  const namesEachOther = (out: EngineEntry, entry: EngineEntry) => {
    const [to, from] = [hintOf(out), hintOf(entry)];
    if (!to && !from) return false;
    if (!isMeant(to, entry) || !isMeant(from, out)) return false;
    // Only the same card pays a top-up by card.
    if (from?.card && from.card !== to?.card) return false;
    // Two banks both know: one of them alone would take an everyday amount for the other side.
    return !(isBank(out) && isBank(entry)) || (to !== null && from !== null && to.card === from.card);
  };
  const cardFee = (out: EngineEntry) => (hintOf(out)?.card ? size(out).times(CARD_FEE_SHARE) : new Big(0));
  const insOf = groupBy(ins.filter((entry) => !taken.has(entry.id)), (entry) => entry.assetId);
  const named = outs.flatMap((out) => {
    if (taken.has(out.id)) return [];
    const candidates = insOf.get(out.assetId) ?? [];
    const found: { out: EngineEntry; in: EngineEntry; withFee: boolean; distance: number }[] = [];
    const fromBank = isBank(out);
    const most = cardFee(out);
    const [sent, sentAt] = [Number(size(out)), time(out)];
    // Plain numbers rule most of them out; what is left is compared exactly.
    const least = (sent - Number(most)) * (1 - 1e-9);
    const limit = sent * (1 + 1e-9);
    for (let index = firstAtOrAfter(candidates, sentAt - BANK_WINDOW); index < candidates.length && time(candidates[index]!) <= sentAt + BANK_WINDOW; index++) {
      const entry = candidates[index]!;
      const arrived = Number(size(entry));
      if (arrived < least || arrived > limit) continue;
      if (!(fromBank || isBank(entry)) || !namesEachOther(out, entry) || !fits(out, entry)) continue;
      const leftover = size(out).minus(size(entry));
      const distance = Math.abs(time(entry) - sentAt);
      if (distance > CARD_WINDOW && (hintOf(out)?.card || hintOf(entry)?.card)) continue;
      if (leftover.gte(0) && leftover.lte(most)) found.push({ out, in: entry, withFee: leftover.gt(0), distance });
    }
    return found;
  });
  named.sort((a, b) => Number(a.withFee) - Number(b.withFee) || a.distance - b.distance || byTimeThenId(a.out, b.out) || compareText(a.in.id, b.in.id));
  for (const pair of named) if (!taken.has(pair.out.id) && !taken.has(pair.in.id)) link(pair.out, [pair.in], 'bank', cardFee(pair.out));

  // 3. Hash match: every deposit with the withdrawal's hash, if their sum is not more than out.
  const hashKey = (entry: EngineEntry) => `${entry.assetId}|${entry.txHash}`;
  const outsByHash = groupBy(outs.filter((out) => out.txHash && !taken.has(out.id)), hashKey);
  const insByHash = groupBy(ins.filter((entry) => entry.txHash && !taken.has(entry.id)), hashKey);
  const inHashTime = (out: EngineEntry, entry: EngineEntry) => time(entry) >= time(out) - HASH_SKEW;
  for (const [key, sameHashOuts] of outsByHash) {
    const deposits = insByHash.get(key) ?? [];
    /** Free withdrawals of this transaction that may belong to a deposit by `pair` (fits, or couldPair: also rejected ones). */
    const freeOuts = (pair: typeof fits, entry: EngineEntry) => sameHashOuts.filter((out) => !taken.has(out.id) && pair(out, entry) && inHashTime(out, entry));
    /** A set counts for a deposit as long as one of its pairs was not rejected. */
    const stillOpen = (set: EngineEntry[], entry: EngineEntry) => set.some((out) => fits(out, entry));
    const options = (out: EngineEntry) => deposits.filter((entry) => !taken.has(entry.id) && fits(out, entry) && inHashTime(out, entry));
    // 3a. Several withdrawals that paid one deposit together (an exchange that splits one payout). The only group of
    // pairs the user did not reject is linked, unless a single withdrawal could also have paid the deposit alone. The
    // user decides when both could be true, when several groups fit, or when the only group has a rejected pair (one
    // rejected pair is a question, rejecting every pair keeps them apart).
    // Whether an account's free withdrawals could have paid a deposit: one at least as large, or a fitting set (too
    // many candidates to tell: it could).
    const accountCouldPay = remembered((entry: EngineEntry, accountId: string) => {
      const candidates = freeOuts(couldPair, entry).filter((out) => out.accountId === accountId);
      if (candidates.some((out) => fits(out, entry) && size(out).gte(size(entry)))) return true;
      const sets = groupsFor(entry, candidates, Infinity);
      return sets === null || sets.some((set) => stillOpen(set, entry));
    });
    // The possible payers of a deposit: free withdrawals that could have paid it alone, and every withdrawal of a
    // fitting set whose pair the user did not reject (a set with a rejected pair counts as long as another of its pairs
    // was not, as everywhere); all free ones of accounts that could pay when there are too many to tell.
    const payersOf = remembered((entry: EngineEntry): EngineEntry[] => {
      const free = freeOuts(fits, entry);
      const sets = groupsFor(entry, freeOuts(couldPair, entry), Infinity);
      const members = sets === null ? free.filter((out) => accountCouldPay(entry, out.accountId)) : sets.flat().filter((out) => fits(out, entry));
      return [...new Set([...free.filter((out) => size(out).gte(size(entry))), ...members])];
    });
    /**
     * An open question about `into`: its possible payers ask, and so do the possible payers of every other deposit one
     * of them could have paid, until nothing new comes in. Each withdrawal asks about every deposit it could have paid,
     * so no possible payer of an open deposit is linked elsewhere meanwhile. Collected before anything is taken.
     */
    const questionsAbout = (into: EngineEntry): Map<EngineEntry, EngineEntry[]> => {
      const open = deposits.filter((entry) => !taken.has(entry.id));
      const payers = new Map(open.map((entry) => [entry, payersOf(entry)]));
      const asked = new Map<EngineEntry, EngineEntry[]>();
      const queue = [into];
      const seen = new Set(queue);
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        for (const out of payers.get(entry)!) {
          asked.set(out, [...(asked.get(out) ?? []), entry]);
          for (const other of open.filter((item) => !seen.has(item) && payers.get(item)!.includes(out))) {
            seen.add(other);
            queue.push(other);
          }
        }
      }
      return asked;
    };
    // Sets of free withdrawals of any account that could have paid a deposit (null: too many to tell).
    const freeGroups = (entry: EngineEntry) => groupsFor(entry, freeOuts(fits, entry));
    // Whether a set of withdrawals not linked yet could have paid a deposit (also ones held for another question, which
    // may be the answer here), and also a set with a pair the user rejected as long as another of its pairs was not (as
    // in step 3a, such a set is a question, not ruled out). Too many to tell: yes.
    const groupMayHavePaid = (entry: EngineEntry) => {
      const sets = groupsFor(entry, sameHashOuts.filter((out) => !linkedOuts.has(out.id) && couldPair(out, entry) && inHashTime(out, entry)), Infinity);
      return sets === null || sets.some((set) => stillOpen(set, entry));
    };
    /** Links the one group that paid `into`, or asks the user when another answer is possible; else leaves it. */
    const settleGroup = (into: EngineEntry) => {
      // Only withdrawals that are no possible payer of another open deposit of this transaction.
      const otherPayers = new Set(deposits.filter((other) => other !== into && !taken.has(other.id)).flatMap(payersOf));
      const only = freeOuts(couldPair, into).filter((out) => !otherPayers.has(out));
      if (only.length < 2) return;
      // null: too many candidates to tell.
      const open = groupsFor(into, only.filter((out) => fits(out, into)));
      // With no set free of rejected pairs: sets that still have a pair the user did not reject are a question, never
      // a link (null: too many to tell).
      const partly = open?.length === 0 ? groupsFor(into, only, Infinity) : [];
      const partlyRejected = partly === null ? null : partly.filter((set) => stillOpen(set, into));
      if (open?.length === 0 && partlyRejected?.length === 0) return;
      // The group is the only answer only if no other free withdrawals (e.g. of an account that may also have paid
      // another deposit) form a second one.
      const unique = open?.length === 1 && freeGroups(into)?.length === 1;
      const alone = freeOuts(fits, into).filter((out) => size(out).gte(size(into)));
      if (unique && alone.length === 0) {
        linkGroup(open[0]!, into, 'hash');
        return;
      }
      // Several groups (or too many candidates to tell): every possible payer asks, and the deposit's sheet pairs the
      // right ones. Otherwise the group is asked (its withdrawals can pay nothing else); withdrawals that could have
      // paid the deposit alone ask too.
      const several = !open || open.length > 1 || (open.length === 1 && !unique) || (open.length === 0 && partlyRejected?.length !== 1);
      const questions = questionsAbout(into);
      // Members of sets with a rejected pair are no payers by themselves, but still part of the answer: the ones not
      // rejected ask too (all of them when there were too many to tell).
      for (const out of open?.length === 0 && several ? (partlyRejected === null ? only : partlyRejected.flat()) : []) {
        const found = questions.get(out) ?? [];
        if (fits(out, into) && !found.includes(into)) questions.set(out, [...found, into]);
      }
      const group = several ? null : (open[0] ?? partlyRejected![0]!);
      if (group) {
        for (const member of group) questions.delete(member);
        reviewGroup(group, into);
      }
      for (const [out, found] of questions) review(out, found);
    };
    // Repeated until nothing changes: a deposit settled later can free the withdrawals an earlier one had to leave. A
    // pass counts as a change only if it took something, so the loop always ends.
    for (let changed = true; changed; ) {
      changed = false;
      for (const into of deposits) {
        if (taken.has(into.id)) continue;
        const takenBefore = taken.size;
        settleGroup(into);
        if (taken.size > takenBefore) changed = true;
      }
    }
    // 3b. One withdrawal to its deposits.
    const eligible = sameHashOuts
      .filter((out) => !taken.has(out.id))
      .map((out) => ({ out, found: options(out) }))
      .filter((item) => item.found.length > 0);
    // A withdrawal that shares a possible deposit with another one goes to the user, the others match normally. A
    // withdrawal smaller than a deposit cannot have paid it alone, so it does not compete for it.
    const offers = new Map<string, number>();
    for (const item of eligible) for (const entry of item.found) if (size(entry).lte(size(item.out))) offers.set(entry.id, (offers.get(entry.id) ?? 0) + 1);
    // A withdrawal is not linked alone where a group of free withdrawals could have paid the deposit just as well.
    // Cheap checks first: the group search runs only for a withdrawal that could otherwise be linked.
    const canLink = (item: (typeof eligible)[number]) =>
      totalSize(item.found).lte(size(item.out)) && item.found.every((entry) => (offers.get(entry.id) ?? 0) <= 1) && item.found.every((entry) => !groupMayHavePaid(entry));
    // Links first, then the questions about what is left: a deposit is never linked and offered for review at once.
    // Decided before linking: a link changes which withdrawals are free.
    const linkable = new Set(eligible.filter(canLink));
    const linkedHere = new Set<string>();
    for (const item of linkable) {
      link(item.out, item.found, 'hash');
      for (const entry of item.found) linkedHere.add(entry.id);
    }
    for (const item of eligible.filter((other) => !linkable.has(other))) {
      const found = item.found.filter((entry) => !linkedHere.has(entry.id));
      if (found.length > 0) review(item.out, found);
    }
  }

  // 4. Amount match: closest time wins, each entry used once, ties go to the review list.
  interface Pair {
    out: EngineEntry;
    in: EngineEntry;
    distance: number;
  }
  const amountPairs: Pair[] = [];
  const insByAsset = groupBy(
    ins.filter((entry) => !taken.has(entry.id) && !isBank(entry)),
    (entry) => entry.assetId,
  );
  for (const out of outs) {
    if (taken.has(out.id) || isBank(out)) continue;
    const outSize = size(out);
    const limit = tolerance([out]);
    const candidates = insByAsset.get(out.assetId) ?? [];
    for (let index = firstAtOrAfter(candidates, time(out)); index < candidates.length; index++) {
      const entry = candidates[index]!;
      const distance = time(entry) - time(out);
      if (distance > AMOUNT_WINDOW) break;
      if (!fits(out, entry)) continue;
      // Two known hashes never match here: equal ones are the hash path, different ones are different transactions.
      if (out.txHash && entry.txHash) continue;
      const inSize = size(entry);
      if (inSize.gt(outSize) || outSize.minus(inSize).gt(limit)) continue;
      amountPairs.push({ out, in: entry, distance });
    }
  }
  amountPairs.sort((a, b) => a.distance - b.distance || byTimeThenId(a.out, b.out) || compareText(a.in.id, b.in.id));
  const pairsByOut = groupBy(amountPairs, (pair) => pair.out.id);
  const pairsByIn = groupBy(amountPairs, (pair) => pair.in.id);
  /**
   * Every free pair at the same distance that shares an entry with this one, directly or through other such pairs.
   * Each entry's pairs are scanned once.
   */
  const tiedWith = (pair: Pair): Pair[] => {
    const tied = new Set<Pair>();
    const visited = new Set<Pair[] | undefined>();
    const queue = [pairsByOut.get(pair.out.id), pairsByIn.get(pair.in.id)];
    for (const entryPairs of queue) {
      if (visited.has(entryPairs)) continue;
      visited.add(entryPairs);
      for (const other of entryPairs ?? []) {
        if (other.distance !== pair.distance || taken.has(other.out.id) || taken.has(other.in.id) || tied.has(other)) continue;
        tied.add(other);
        queue.push(pairsByOut.get(other.out.id), pairsByIn.get(other.in.id));
      }
    }
    return [...tied];
  };
  for (const pair of amountPairs) {
    if (taken.has(pair.out.id) || taken.has(pair.in.id)) continue;
    const tied = tiedWith(pair);
    if (tied.length === 1) {
      link(pair.out, [pair.in], 'amount');
      continue;
    }
    for (const outPairs of groupBy(tied, (item) => item.out.id).values()) review(outPairs[0]!.out, outPairs.map((item) => item.in));
  }

  // 5. Amount groups, without a hash to go by: the only set of withdrawals of one account within 48 h before a
  // deposit that adds up to it is a question for the user, never linked automatically.
  const outsByAsset = groupBy(
    outs.filter((out) => !taken.has(out.id) && !isBank(out)),
    (out) => out.assetId,
  );
  for (const into of ins) {
    if (taken.has(into.id) || isBank(into)) continue;
    const sameAsset = outsByAsset.get(into.assetId) ?? [];
    const before: EngineEntry[] = [];
    for (let index = firstAtOrAfter(sameAsset, time(into) - AMOUNT_WINDOW); index < sameAsset.length && time(sameAsset[index]!) <= time(into); index++) {
      const out = sameAsset[index]!;
      if (!taken.has(out.id) && fits(out, into) && !(out.txHash && into.txHash)) before.push(out);
    }
    const groups = before.length > 1 ? groupsFor(into, before) : null;
    if (groups?.length === 1) reviewGroup(groups[0]!, into);
  }

  transfers.sort((a, b) => byTimeThenId(a.out, b.out));
  reviewCandidates.sort((a, b) => compareText(a.outEntryId, b.outEntryId));
  const autoLinks: AutoTransferLink[] = transfers
    .filter((transfer) => transfer.method !== 'confirmed')
    .map((transfer) => ({
      outEntryId: transfer.out.id,
      inEntryIds: transfer.ins.map((entry) => entry.id),
      method: transfer.method as AutoTransferLink['method'],
      leftover: transfer.leftover.toFixed(),
      leftoverAs: transfer.leftoverAs,
    }));
  return { transfers, autoLinks, reviewCandidates };
}

/**
 * Leftover tolerance of one withdrawal or of several that paid one deposit together: max(reported fees, 0.5 % of
 * what they sent). The reported fee of a withdrawal is the fee legs of the same asset in its group.
 */
function toleranceOf(entries: EngineEntry[]): (outs: EngineEntry[]) => Big {
  const fees = new Map<string, Big>();
  const key = (entry: EngineEntry) => `${entry.groupId}|${entry.accountId}|${entry.assetId}`;
  for (const entry of entries) {
    if (entry.kind !== 'fee') continue;
    if (amountOf(entry).gte(0)) continue;
    fees.set(key(entry), (fees.get(key(entry)) ?? new Big(0)).plus(size(entry)));
  }
  return (outs) => {
    // Withdrawals of one group (one exchange record) share its fee legs: counted once.
    const groupKeys = new Set(outs.map(key));
    const fee = [...groupKeys].reduce((sum, item) => sum.plus(fees.get(item) ?? 0), new Big(0));
    const share = totalSize(outs).times(TOLERANCE_SHARE);
    return fee.gt(share) ? fee : share;
  };
}

/** Index of the first entry (sorted by time) at or after `start`. */
function firstAtOrAfter(sorted: EngineEntry[], start: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (time(sorted[middle]!) < start) low = middle + 1;
    else high = middle;
  }
  return low;
}
