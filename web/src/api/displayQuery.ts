// What a page's address and the display mode ask the server for. Plain functions: the pages read them through their
// hooks (query.ts, currency.tsx), and the start of the app (early.ts) before React runs, so both ask for the same.
import { FEE_MODES, isDisplayMode, RANGE_KEYS, type DisplayCurrency, type DisplayMode, type FeeMode, type RangeKey, type RangeQuery, type TransactionsQuery } from '@wealthview/shared';
import { deviceChoice } from '../components/deviceSwitch';

const DEFAULT_RANGE: RangeKey = 'ALL';

/** Whether gains are those after or before fees, on every page of this device. */
export const feeMode = deviceChoice<FeeMode>('wealthview.fees', FEE_MODES);
export const feeQuery = (mode: FeeMode): Pick<RangeQuery, 'fees'> => (mode === 'before' ? { fees: mode } : {});

/** `?currency=` overrides the saved mode for that view. */
export function modeOf(params: URLSearchParams, saved: DisplayMode): DisplayMode {
  const fromUrl = params.get('currency');
  return isDisplayMode(fromUrl) ? fromUrl : saved;
}

export function rangeQueryOf(params: URLSearchParams, currencies: { currency: DisplayCurrency; priceCurrency: DisplayCurrency }): RangeQuery & { range: RangeKey } {
  const raw = params.get('range');
  const range = (RANGE_KEYS as readonly string[]).includes(raw ?? '') ? (raw as RangeKey) : DEFAULT_RANGE;
  const query: RangeQuery & { range: RangeKey } = { range, currency: currencies.currency, priceCurrency: currencies.priceCurrency };
  if (range === 'custom') {
    query.from = params.get('from') ?? undefined;
    query.to = params.get('to') ?? undefined;
  }
  return query;
}

/** What the page of an account asks for: it is itself in every view, and knows no gain. */
export const accountQuery = ({ range, from, to, currency }: RangeQuery): RangeQuery => ({ range, from, to, currency });

/** Operations on one page of a list. */
export const PAGE_SIZE = 50;
/** One page of the operations: those of the picked filters and view. */
export const operationsQuery = (currency: DisplayCurrency, listed: TransactionsQuery, offset = 0): TransactionsQuery => ({ currency, ...listed, offset, limit: PAGE_SIZE });
/** The bookings of an account, one page of them. */
export const bookingsQuery = (accountId: string, assetId: string, { currency }: RangeQuery, q?: string, offset = 0): TransactionsQuery => ({ currency, account: accountId, asset: assetId, q, offset, limit: PAGE_SIZE });

// The saved display mode as this device saw it last, a guess for the next start (early.ts). A logout or a 401
// forgets it.
const MODE_KEY = 'wealthview.lastMode';

/** null: not known (first start, signed out, storage blocked). */
export function rememberedMode(): DisplayMode | null {
  try {
    const mode = localStorage.getItem(MODE_KEY);
    return isDisplayMode(mode) ? mode : null;
  } catch {
    return null;
  }
}

export function rememberMode(mode: DisplayMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // Storage blocked: the pages ask once the start answer is there.
  }
}

/** The franc mode this device used last (CHF or Mixed): where a tap on "USD" leads back to. */
const FRANC_KEY = 'wealthview.francMode';

export function francMode(): DisplayMode {
  try {
    return localStorage.getItem(FRANC_KEY) === 'MIXED' ? 'MIXED' : 'CHF';
  } catch {
    return 'CHF';
  }
}

export function rememberFrancMode(mode: DisplayMode): void {
  if (mode === 'USD') return;
  try {
    localStorage.setItem(FRANC_KEY, mode);
  } catch {
    // Storage blocked: CHF.
  }
}

const MARK_KEY = 'wealthview.signedOut';

/** Changes with every logout or 401 in any tab of this browser, and is gone with a cleared storage. */
export function signedOutMark(): string | null {
  try {
    return localStorage.getItem(MARK_KEY);
  } catch {
    return null;
  }
}

/** The mark of now, made if there is none yet. null: storage blocked or full. */
export function ensureMark(): string | null {
  try {
    if (localStorage.getItem(MARK_KEY) === null) localStorage.setItem(MARK_KEY, `${Date.now()} ${Math.random()}`);
  } catch {
    // Without a mark nothing is asked for early.
  }
  return signedOutMark();
}

/** A logout or a 401: forgets the mode, and every tab sees another mark (early.ts), or none if it cannot be written. */
export function noteSignedOut(): void {
  try {
    localStorage.removeItem(MODE_KEY);
    localStorage.removeItem(MARK_KEY);
  } catch {
    // Storage blocked: nothing is asked for early then.
  }
  ensureMark();
}

/** Every month there is: the page picks one of them. */
export const moneyQuery = ({ currency }: Pick<RangeQuery, 'currency'>): RangeQuery => ({ currency, range: 'ALL' });
