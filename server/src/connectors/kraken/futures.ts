// The open contracts of Kraken's futures account. They need a key of their own (Kraken Pro, "Futures trading API"), which
// may only read. A position is held like an asset: its size, at the price of what one unit has made so far, so its value
// is the gain that is not realized yet. What it was worth before the key was there nobody says.
import { createHash, createHmac } from 'node:crypto';
import Big from 'big.js';
import { FUTURES_POSITION, RetryLaterError, type RawAsset, type RawBalance, type RawEntry, type RawPrice, type SyncContext } from '@wealthview/shared';
import { BadAnswerError, HttpError } from '../../http/index';
import { decimalOf } from '../common';
import { mapAsset } from './assets';
import { FUTURES_ACCOUNT } from './ledger';

const HOST = 'https://futures.kraken.com';
const KEY_PATH = '/api/auth/v1/api-keys/v3/check';
const PERMISSIONS = { general: 'READ_ONLY', transfer: 'NO_ACCESS' };

interface Position {
  symbol: string;
  side: 'long' | 'short';
  size: number;
  /** Average price it was opened at, in USD. */
  price: number;
  unrealizedPnl: number;
  unrealizedFunding?: number;
  pnlCurrency?: string;
  maxFixedLeverage?: number;
}

export interface FuturesState {
  /** When it was read. */
  time: string;
  positions: Position[];
  /** Money of the account per currency. */
  money: Record<string, { quantity: number }>;
}

export const hasFuturesKey = ({ secrets }: Pick<SyncContext, 'secrets'>) => Boolean(secrets.futuresKey?.trim() || secrets.futuresSecret?.trim());

let lastNonce = 0;
/** Authent = base64(HMAC-SHA512(base64decode(secret), SHA256(nonce + path))), for a GET without parameters. */
export function authent(nonce: string, path: string, secret: string): string {
  const hash = createHash('sha256').update(nonce + path).digest();
  return createHmac('sha512', Buffer.from(secret, 'base64')).update(hash).digest('base64');
}

/** `path` is what is signed: without "/derivatives", which stands before it in the address. */
async function get<T>(ctx: SyncContext, path: string, prefix = ''): Promise<T> {
  const key = ctx.secrets.futuresKey?.trim() ?? '';
  const secret = ctx.secrets.futuresSecret?.trim() ?? '';
  if (!key || !secret) throw new Error('Kraken Futures needs both its public and its private key');
  if (![key, secret].every((value) => /^[A-Za-z0-9+/=]+$/.test(value))) throw new Error('Kraken Futures key has invalid characters');
  const response = await ctx.http.request(`${HOST}${prefix}${path}`, {
    signal: ctx.signal,
    prepare: () => {
      lastNonce = Math.max(Date.now(), lastNonce + 1);
      const nonce = String(lastNonce);
      return { headers: { APIKey: key, Nonce: nonce, Authent: authent(nonce, path, secret) } };
    },
  });
  const url = `${HOST}${prefix}${path}`;
  const wrongKey = (why: string) => new Error(`Kraken Futures does not accept the key (${why}). It has to be one of the "Futures trading API" (Kraken Pro, Settings, API, at the bottom), copied whole and not deleted`);
  if (response.status === 401 || response.status === 403) throw wrongKey(`HTTP ${response.status}`);
  if (!response.ok) throw new HttpError(response.status, url);
  const answer = (await response.json().catch((error: unknown) => {
    ctx.signal.throwIfAborted();
    throw new BadAnswerError(url, error);
  })) as T & { result?: string; error?: string };
  if (answer.result === 'error') {
    const error = String(answer.error ?? 'error').replaceAll(key, '[redacted]');
    if (/authentication|apikey|nonce/i.test(error)) throw wrongKey(error);
    if (/apilimit|unavailable|server/i.test(error)) throw new RetryLaterError(`Kraken Futures does not answer right now (${error}).`, new Date(ctx.now().getTime() + 5 * 60_000));
    throw new Error(`Kraken Futures refused the question (${error})`);
  }
  return answer;
}

/** Kraken offers full access first when a key is made: a key that may trade or withdraw is refused. */
export async function checkFuturesKey(ctx: SyncContext): Promise<string[]> {
  const { permissions } = await get<{ permissions?: Record<string, string> }>(ctx, KEY_PATH);
  if (!permissions) return ['Kraken Futures does not say what the key may do'];
  // What it does not say counts as too much: only a clear no is one.
  const more = Object.entries({ transfer: 'unknown', ...permissions }).filter(([name, value]) => value !== 'NO_ACCESS' && value !== PERMISSIONS[name as keyof typeof PERMISSIONS]);
  if (more.length > 0) return [`The Futures key may do more than read (${more.map(([name, value]) => `${name} ${value}`).join(', ')}); create one with General API "Read only" and Withdrawal API "No access"`];
  return permissions.general === PERMISSIONS.general ? [] : ['The Futures key may not read; create one with General API "Read only"'];
}

export async function readFutures(ctx: SyncContext): Promise<FuturesState> {
  const problems = await checkFuturesKey(ctx);
  if (problems.length > 0) throw new Error(problems.join('; '));
  const { openPositions } = await get<{ openPositions?: Position[] }>(ctx, '/api/v3/openpositions', '/derivatives');
  const { accounts } = await get<{ accounts?: { flex?: { currencies?: FuturesState['money'] } } }>(ctx, '/api/v3/accounts', '/derivatives');
  if (!Array.isArray(openPositions) || typeof accounts !== 'object') throw new Error('Kraken Futures sent an unreadable answer');
  for (const { size, price, unrealizedPnl } of openPositions) if (![size, price, unrealizedPnl].every(Number.isFinite) || size <= 0) throw new Error('Kraken Futures sent an unreadable position');
  const other = openPositions.find(({ pnlCurrency }) => (pnlCurrency ?? 'USD') !== 'USD');
  if (other) throw new Error(`Kraken Futures: the gain of ${other.symbol} is in ${other.pnlCurrency}, which WealthView does not read yet`);
  return { time: ctx.now().toISOString(), positions: openPositions, money: accounts.flex?.currencies ?? {} };
}

const assetOf = ({ symbol }: Pick<Position, 'symbol'>) => `${FUTURES_POSITION}${symbol}`;
/** "PF_XBTUSD": bitcoin. */
const coinOf = (symbol: string) => {
  const code = /^[A-Z]+_([A-Z0-9]+?)USD/.exec(symbol)?.[1] ?? symbol;
  return mapAsset(code) ?? code;
};
const usd = (value: number) => new Intl.NumberFormat('de-CH', { maximumFractionDigits: value < 10 ? 4 : 2 }).format(value).replace(/’/g, "'");

/** Id of an entry: the position and what its size was afterwards, so the next sync knows whether it changed. */
const PREFIX = 'position|';
const sizeAfter = (ids: string[], symbol: string) => ids.filter((id) => id.startsWith(`${PREFIX}${symbol}|`)).sort().at(-1)?.split('|')[3] ?? '0';

/**
 * The entries that bring what is held to `positions`. `tradedAt`: when the ledger last booked a contract. A position that
 * got smaller did so then, not when it was seen: else its gain would stand beside the money it became.
 */
export function positionEntries({ time: seen, positions }: Pick<FuturesState, 'time' | 'positions'>, knownIds: string[], tradedAt: string | null = null): { entries: RawEntry[]; assets: RawAsset[]; prices: RawPrice[] } {
  const known = [...new Set(knownIds.map((id) => id.split('|')[1]!))];
  const entries = [...new Set([...known, ...positions.map((position) => position.symbol)])].flatMap((symbol): RawEntry[] => {
    const now = new Big(positions.find((position) => position.symbol === symbol)?.size ?? 0);
    const change = now.minus(sizeAfter(knownIds, symbol));
    if (change.eq(0)) return [];
    const before = knownIds.filter((item) => item.startsWith(`${PREFIX}${symbol}|`)).sort().at(-1)?.split('|')[2] ?? '';
    const time = change.lt(0) && tradedAt !== null && tradedAt > before && tradedAt < seen ? tradedAt : seen;
    const id = `${PREFIX}${symbol}|${time}|${now.toFixed()}`;
    // Nothing is paid for a contract: what it makes is booked as money when it is closed.
    return [{ accountExternalId: FUTURES_ACCOUNT, externalId: id, time, groupId: id, kind: 'adjustment', asset: assetOf({ symbol }), amount: change.toFixed(), quoteChf: 0, note: now.eq(0) ? 'Futures: position closed' : `Futures: position of ${now.toFixed()}`, raw: null }];
  });
  return {
    entries,
    assets: positions.map(({ symbol, side, size, price, maxFixedLeverage }) => ({
      id: assetOf({ symbol }),
      symbol: `${coinOf(symbol)} Futures`,
      name: `${side === 'short' ? 'Short' : 'Long'} ${new Big(size).toFixed()} ${coinOf(symbol)} from ${usd(price)} USD${maxFixedLeverage ? `, up to ${maxFixedLeverage}x` : ''}`,
      kind: 'crypto',
      decimals: 8,
      changes: true,
    })),
    prices: positions.map((position) => ({ asset: assetOf(position), usd: (position.unrealizedPnl + (position.unrealizedFunding ?? 0)) / position.size, time: seen })),
  };
}
export const POSITION_IDS = PREFIX;

export const futuresBalances = ({ time, positions, money }: FuturesState): RawBalance[] => [
  ...Object.entries(money).flatMap(([code, { quantity }]) => {
    const asset = mapAsset(code);
    return asset ? [{ accountExternalId: FUTURES_ACCOUNT, asset, amount: decimalOf('Kraken Futures', quantity, `balance for ${code}`).toFixed(), time, aligned: true }] : [];
  }),
  ...positions.map((position) => ({ accountExternalId: FUTURES_ACCOUNT, asset: assetOf(position), amount: new Big(position.size).toFixed(), time, aligned: true })),
];
