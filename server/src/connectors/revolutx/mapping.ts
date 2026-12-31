// Maps Revolut X transactions to normalized entries (DESIGN.md 3.2).
import Big from 'big.js';
import type { RawEntry, RawEntryKind } from '@wealthview/shared';
import { decimalOf, normalizeTxHash } from '../common';

/** The only account of a Revolut X source. */
export const ACCOUNT_ID = 'main';

/** Account type of the Revolut X balance itself; every other type (revolut, external_...) is outside it. */
const OWN_ACCOUNT_TYPE = 'revolut_x';

interface TransactionLeg {
  amount: string | number;
  currency: string;
  /** Only in the details response. */
  fee?: string | number;
  fee_currency?: string;
  account?: { type?: string };
}

/** One item of GET /1.0/transactions, or the details of GET /1.0/transactions/{id} (more fields). */
export interface Transaction {
  id: string;
  type: string;
  status: string;
  source?: TransactionLeg;
  destination?: TransactionLeg;
  /** Unix ms. */
  created_date: number;
  /** Unix ms; absent while pending. */
  processed_date?: number;
  crypto_transaction_hash?: string;
  network?: string;
}

/** Types that move no quantity: the reported total balance already includes staked coins. */
const NO_ENTRY_TYPES = new Set(['stake', 'un_stake']);

export function assetId(currency: string): string {
  return currency.trim().toUpperCase();
}

/** True for transactions that never produce entries (stake, un_stake): no details are fetched for them. */
export function producesEntries(tx: Transaction): boolean {
  return !NO_ENTRY_TYPES.has(tx.type);
}

/**
 * The externalId that `ctx.isKnown` checks: the received asset for buy/sell (and receive, reward),
 * the moved asset for send.
 */
export function mainExternalId(tx: Transaction): string | null {
  const leg = tx.type === 'send' ? (tx.source ?? tx.destination) : (tx.destination ?? tx.source);
  return leg ? `${tx.id}:${assetId(leg.currency)}` : null;
}

function isOwn(leg: TransactionLeg, side: 'source' | 'destination', type: string): boolean {
  const accountType = leg.account?.type;
  if (accountType) return accountType === OWN_ACCOUNT_TYPE;
  // Without an account type: buy/sell legs are both in Revolut X, a send leaves it, the rest arrives in it.
  if (type === 'buy' || type === 'sell') return true;
  return type === 'send' ? side === 'source' : side === 'destination';
}

function kindOf(type: string, signedAmount: Big): RawEntryKind {
  switch (type) {
    case 'buy':
    case 'sell':
      return 'trade';
    case 'receive':
    case 'send':
      return signedAmount.gte(0) ? 'deposit' : 'withdrawal';
    case 'reward':
      return 'income';
    default:
      return 'adjustment';
  }
}

interface MapWarning {
  message: string;
  data: Record<string, unknown>;
}

/**
 * Entries of one completed transaction from its details. Leg amounts are net (the actual balance change). The fee
 * (shown on one leg, in `fee_currency`) is applied to the booked leg in that currency: it becomes gross (net + fee)
 * plus a `fee` leg of −fee, so the legs still sum to the balance change. For a receive, Revolut X shows the fee on the
 * source leg, so it lands on the received leg. A buy/sell leg held outside Revolut X (e.g. paid from the regular Revolut
 * account) gets a funding entry in its own group that moves it into (or out of) Revolut X first.
 */
export function mapTransaction(tx: Transaction, warn: (warning: MapWarning) => void = () => undefined): RawEntry[] {
  if (tx.status !== 'completed' || !producesEntries(tx)) return [];
  const trade = tx.type === 'buy' || tx.type === 'sell';
  // Half a trade must never be stored: its main leg would count as known and the other leg would be lost for good.
  if (trade && (!tx.source || !tx.destination)) throw new Error(`Revolut X ${tx.type} ${tx.id} without both legs`);
  const time = new Date(tx.processed_date ?? tx.created_date).toISOString();
  const txHash = tx.type === 'send' || tx.type === 'receive' ? normalizeTxHash(tx.network, tx.crypto_transaction_hash) : undefined;
  const feeLegs = [tx.source, tx.destination].filter((leg) => leg?.fee !== undefined && !decimalOf('Revolut X', leg.fee, 'fee').eq(0));
  // The spec puts the fee on at most one leg.
  if (feeLegs.length > 1) warn({ message: 'Revolut X fee on both legs, only the first is booked', data: { id: tx.id } });
  const feeLeg = feeLegs[0];
  const fee = feeLeg ? new Big(feeLeg.fee!).abs() : new Big(0);
  const feeAsset = feeLeg ? assetId(feeLeg.fee_currency ?? feeLeg.currency) : null;
  let feeBooked = false;
  const entries: RawEntry[] = [];
  const add = (externalId: string, groupId: string, kind: RawEntryKind, asset: string, amount: Big, hash?: string) =>
    entries.push({
      accountExternalId: ACCOUNT_ID,
      externalId,
      time,
      groupId,
      kind,
      asset,
      amount: amount.toFixed(),
      ...(hash ? { txHash: hash } : {}),
      raw: tx,
    });

  const sides = [
    { side: 'source' as const, leg: tx.source, sign: -1 },
    { side: 'destination' as const, leg: tx.destination, sign: 1 },
  ];
  for (const { side, leg, sign } of sides) {
    if (!leg) continue;
    const own = isOwn(leg, side, tx.type);
    if (!own && !trade) continue; // the other end of a receive/send is not ours
    const asset = assetId(leg.currency);
    const legId = `${tx.id}:${asset}`;
    const net = decimalOf('Revolut X', leg.amount, 'amount').abs().times(sign);
    if (!own) {
      // Funding from (or payout to) an account outside Revolut X, booked before the trade in its own group.
      add(`${legId}:funding`, `${tx.id}:funding`, net.lt(0) ? 'deposit' : 'withdrawal', asset, net.neg());
    }
    const feeHere = !feeBooked && fee.gt(0) && feeAsset === asset;
    const principal = feeHere ? net.plus(fee) : net;
    add(legId, tx.id, kindOf(tx.type, principal), asset, principal, txHash);
    if (feeHere) {
      add(`${legId}:fee`, tx.id, 'fee', asset, fee.neg());
      feeBooked = true;
    }
  }
  if (fee.gt(0) && !feeBooked) warn({ message: 'Revolut X fee has no booked leg in its currency, fee ignored', data: { id: tx.id, feeAsset } });
  return entries;
}
