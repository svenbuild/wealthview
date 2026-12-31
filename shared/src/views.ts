// Views: which part of the wealth the pages count. "All" is no view (nothing given).
import { MANUAL_SOURCE_ID, type Account, type Asset } from './model';

/** The fixed views. Every entry belongs to exactly one of them, so together they are "All". */
export const VIEW_GROUPS = ['crypto', 'bank', 'funds'] as const;
export type ViewGroup = (typeof VIEW_GROUPS)[number];

/** Money at a bank or written down by hand, funds and shares (whatever holds them), and everything else: coins, and the cash at an exchange. */
export function viewGroupOf(asset: Pick<Asset, 'kind'> | undefined, account: Pick<Account, 'type' | 'sourceId'> | undefined): ViewGroup {
  if (asset?.kind === 'stock' || asset?.kind === 'fund' || account?.type === 'depot') return 'funds';
  return account?.type === 'bank' || (asset?.kind === 'fiat' && account?.sourceId === MANUAL_SOURCE_ID) ? 'bank' : 'crypto';
}

/** Something taken out of a view by hand: "asset:BTC", "source:<id>", "account:<id>", "group:bank", or the money of one currency on an account, "cash:<id>:CHF". */
export type ViewItem = `asset:${string}` | `source:${string}` | `account:${string}` | `cash:${string}:${string}` | `group:${ViewGroup}`;

export const cashItem = ({ accountId, assetId }: { accountId: string; assetId: string }) => `cash:${accountId}:${assetId}` as const;

/** One of the fixed groups (null: all of them) without some assets and sources. */
export interface ViewFilter {
  group: ViewGroup | null;
  without: ViewItem[];
}

/** The filter in a request; `without` is a JSON list. */
export interface ViewQuery {
  group?: ViewGroup;
  without?: string;
}

/** The same query for the same view, in whatever order things were taken out; empty for "All". */
export function viewQuery(view: ViewFilter): ViewQuery {
  return {
    ...(view.group ? { group: view.group } : {}),
    ...(view.without.length > 0 ? { without: JSON.stringify([...new Set(view.without)].sort()) } : {}),
  };
}

export const sameView = (a: ViewFilter, b: ViewFilter) => JSON.stringify(viewQuery(a)) === JSON.stringify(viewQuery(b));

/** A view the user saved; every device shows it. */
export interface SavedView extends ViewFilter {
  id: string;
  name: string;
}

export const MAX_VIEW_NAME = 40;
export const MAX_SAVED_VIEWS = 20;
