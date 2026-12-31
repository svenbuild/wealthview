// The entries of one transaction from its legs (what moved in or out of the account, and the fee it paid).
import type { RawEntry } from '@wealthview/shared';
import { formatUnits } from './amounts';

export interface Leg {
  externalId: string;
  asset: string;
  amount: bigint;
  decimals: number;
  fee?: boolean;
  /** The row the leg comes from, when each leg has its own; otherwise the tx's raw. */
  raw?: unknown;
}

interface TxInfo {
  accountId: string;
  /** Chain-qualified, e.g. evm:1:0x<hash>; also the group id. */
  hash: string;
  time: string;
  raw?: unknown;
}

/**
 * Legs of 0 are dropped. Giving one asset and receiving another in one tx (DEX swap, wrap) is a trade: net per asset, so
 * a refund of the same asset does not count as receiving.
 */
export function legEntries(tx: TxInfo, legs: Leg[]): RawEntry[] {
  const moving = legs.filter((leg) => leg.amount !== 0n);
  const net = new Map<string, bigint>();
  for (const leg of moving) if (!leg.fee) net.set(leg.asset, (net.get(leg.asset) ?? 0n) + leg.amount);
  const trade = [...net.values()].some((amount) => amount > 0n) && [...net.values()].some((amount) => amount < 0n);
  return moving.map((leg) => ({
    accountExternalId: tx.accountId,
    externalId: leg.externalId,
    time: tx.time,
    groupId: tx.hash,
    kind: leg.fee ? 'fee' : trade ? 'trade' : leg.amount > 0n ? 'deposit' : 'withdrawal',
    asset: leg.asset,
    amount: formatUnits(leg.amount, leg.decimals),
    txHash: tx.hash,
    raw: leg.raw ?? tx.raw,
  }));
}
