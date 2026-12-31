// Helpers several connectors share: asset metadata of plain codes, chain-qualified tx hashes, one object per sync, and
// reading answers and stored state.
import Big from 'big.js';
import { FIAT_CURRENCIES, type RawAsset, type SyncContext } from '@wealthview/shared';
import { KNOWN_COINS } from '../prices/assets';
import { assetName } from '../prices/names';

/** Metadata of an asset known only by its code: fiat with 2 decimals, crypto with the decimals of its chain (8 for an unknown one). */
export function assetInfo(id: string): RawAsset {
  const fiat = FIAT_CURRENCIES.has(id);
  return { id, symbol: id, name: assetName(id, fiat), kind: fiat ? 'fiat' : 'crypto', decimals: fiat ? 2 : (KNOWN_COINS[id]?.decimals ?? 8) };
}

/** EVM chain ids by normalized network name (exchange spellings). Unknown networks get no tx hash. */
const EVM_CHAINS: Record<string, number> = {
  ETHEREUM: 1,
  ETH: 1,
  ERC20: 1,
  ARBITRUM: 42161,
  ARBITRUMONE: 42161,
  BASE: 8453,
  OPTIMISM: 10,
  OP: 10,
  POLYGON: 137,
  MATIC: 137,
  BSC: 56,
  BNB: 56,
  BNBSMARTCHAIN: 56,
  BEP20: 56,
  GNOSIS: 100,
  LINEA: 59144,
};
const BITCOIN_NETWORKS = new Set(['BITCOIN', 'BTC']);

/**
 * Chain-qualified hash in the format of the chain connectors (btc:<hash>, evm:<chainId>:0x<hash>). Only hex hashes:
 * an exchange's text for a move inside the exchange ("Internal transfer ...") gets none.
 */
export function normalizeTxHash(network: string | undefined, hash: string | undefined): string | undefined {
  if (!network || !hash?.trim()) return undefined;
  const name = network.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const bare = hash.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]+$/.test(bare)) return undefined;
  if (BITCOIN_NETWORKS.has(name)) return `btc:${bare}`;
  const chainId = EVM_CHAINS[name];
  return chainId === undefined ? undefined : `evm:${chainId}:0x${bare}`;
}

/**
 * One object per sync: fetchBalances and fetchEntries get the same context, so a module can keep what it read with
 * the balances (e.g. the ledger they were read at, where its entries stop so they match them).
 */
export function perSync<T, A extends unknown[] = []>(create: (ctx: SyncContext, ...args: A) => T): (ctx: SyncContext, ...args: A) => T {
  const made = new WeakMap<SyncContext, T>();
  return (ctx, ...args) => {
    let value = made.get(ctx);
    if (!value) {
      value = create(ctx, ...args);
      made.set(ctx, value);
    }
    return value;
  };
}

/** The whole numbers of a stored object; anything else is dropped (a malformed state only means reading again). */
export function wholeNumbers(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, item]) => Number.isSafeInteger(item))) as Record<string, number>;
}

/** A token has at most 78 digits before the point and 255 after it. Written out, 1e300000000 would fill the memory. */
const MAX_EXPONENT = 300;

/** A decimal field of an exchange's answer; a missing or malformed one fails the sync (a guessed 0 would book wrong balances or entries). */
export function decimalOf(exchange: string, value: unknown, what: string): Big {
  try {
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error();
    const number = new Big(value);
    if (Math.abs(number.e) > MAX_EXPONENT) throw new Error();
    return number;
  } catch {
    throw new Error(`${exchange} sent an unreadable ${what}`);
  }
}

/** The query string of the parameters that have a value, in their order. */
export function queryOf(params: Record<string, string | undefined>): URLSearchParams {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value !== undefined) query.set(name, value);
  return query;
}
