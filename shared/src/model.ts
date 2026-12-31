// Normalized data model shared by server and web (DESIGN.md 2.2).
// Conventions: ids are text (ULID), times are UTC ISO strings, days are UTC days (YYYY-MM-DD),
// quantities are decimal strings, money values are numbers in a display currency.

/** Source kinds with a connector in the registry. The virtual transit source is not one of them. */
export const SOURCE_KINDS = ['kraken', 'revolutx', 'onekey', 'revolut', 'raiffeisen', 'finanzeninvest'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
/** Sources whose accounts are at a bank or a broker. */
export const BANK_KINDS: ReadonlySet<SourceKind> = new Set<SourceKind>(['revolut', 'raiffeisen', 'finanzeninvest']);

/** The currencies the ECB publishes a rate for. */
export const ECB_CURRENCIES: ReadonlySet<string> = new Set([
  'CHF', 'EUR', 'USD', 'GBP', 'JPY', 'CAD', 'AUD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'BGN', 'SGD',
  'BRL', 'CNY', 'HKD', 'IDR', 'ILS', 'INR', 'ISK', 'KRW', 'MXN', 'MYR', 'NZD', 'PHP', 'THB', 'TRY', 'ZAR',
]);
/**
 * ISO codes of fiat money a source may report: stored as kind fiat, shown with two decimals. The ones after the ECB's have
 * their rate from other central banks. No coin of an exchange has one of these codes, but Kraken's RON: it is the coin
 * Ronin, not the Romanian leu, so Kraken checks its own shorter list.
 */
export const FIAT_CURRENCIES: ReadonlySet<string> = new Set([...ECB_CURRENCIES, 'AED', 'ARS', 'CLP', 'COP', 'EGP', 'KZT', 'MAD', 'QAR', 'RSD', 'SAR', 'TWD', 'UAH', 'VND']);

/** The two display currencies. Every money value the engine or the API produces is in one of them. */
export const DISPLAY_CURRENCIES = ['CHF', 'USD'] as const;
export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];
export const DEFAULT_CURRENCY: DisplayCurrency = 'CHF';

export function isDisplayCurrency(value: unknown): value is DisplayCurrency {
  return (DISPLAY_CURRENCIES as readonly unknown[]).includes(value);
}

/**
 * What the app shows money in: one currency for everything, or MIXED: market prices per unit in USD (as on the
 * exchanges), the user's own money in CHF.
 */
export const DISPLAY_MODES = ['CHF', 'USD', 'MIXED'] as const;
export type DisplayMode = (typeof DISPLAY_MODES)[number];
export const DEFAULT_MODE: DisplayMode = 'CHF';

export function isDisplayMode(value: unknown): value is DisplayMode {
  return (DISPLAY_MODES as readonly unknown[]).includes(value);
}

/** Currency of the user's amounts (`currency`) and of market prices per unit (`priceCurrency`) in a display mode. */
export function currenciesOf(mode: DisplayMode): { currency: DisplayCurrency; priceCurrency: DisplayCurrency } {
  return mode === 'MIXED' ? { currency: 'CHF', priceCurrency: 'USD' } : { currency: mode, priceCurrency: mode };
}

/** Setting key of the remembered display mode (named when there were only the two currencies). */
export const DISPLAY_CURRENCY_SETTING = 'display_currency';

/** Fixed ids of the virtual source and account that hold transfers in flight (created by migration 0001). */
export const TRANSIT_SOURCE_ID = 'transit';
export const TRANSIT_ACCOUNT_ID = 'transit';

/**
 * Fixed id (and kind) of the built-in source of manual entries (created by migration 0106). Not a SourceKind: no
 * connector, never synced, not on the Sources screen. Its accounts are the manual accounts the user names.
 */
export const MANUAL_SOURCE_ID = 'manual';
/** External id prefix of entries the user made by hand. */
export const MANUAL_ENTRY_PREFIX = 'manual:';

/** Who made an entry: a connector (null) or the user by hand. */
export type EntryOrigin = 'manual' | null;

export function entryOrigin(externalId: string): EntryOrigin {
  return externalId.startsWith(MANUAL_ENTRY_PREFIX) ? 'manual' : null;
}

/** Ids of open futures contracts at Kraken start with this: held like an asset, worth what they have made so far. */
export const FUTURES_POSITION = 'KRAKEN-FUTURES:';
export const isFuturesPosition = (assetId: string) => assetId.startsWith(FUTURES_POSITION);

export type AssetKind = 'crypto' | 'fiat' | 'stock' | 'fund';

export type AccountType = 'exchange' | 'wallet' | 'bank' | 'depot' | 'transit';
/** At a bank or a broker: may be overdrawn, and the tax report leaves it out. */
export const isBankAccount = ({ type }: { type: AccountType }) => type === 'bank' || type === 'depot';

export const ENTRY_KINDS = [
  'trade',
  'fee',
  'deposit',
  'withdrawal',
  'transfer_in',
  'transfer_out',
  'income',
  'internal',
  'adjustment',
] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

/** Entry kinds a connector may emit. transfer_in/out are decided by the engine only. */
export type RawEntryKind = Exclude<EntryKind, 'transfer_in' | 'transfer_out'>;
/** The same kinds are the ones a user may set as an override. */
export const RAW_ENTRY_KINDS = ENTRY_KINDS.filter((kind): kind is RawEntryKind => kind !== 'transfer_in' && kind !== 'transfer_out');

/** Exchanges whose public market data prices an asset (DESIGN.md 2.4). */
export const PRICE_VENUES = ['binance', 'kraken', 'revolutx'] as const;
export type PriceVenue = (typeof PRICE_VENUES)[number];

/** One trading pair of an exchange: `symbol` as the exchange's market data endpoints take it, `quote` its quote asset. */
export interface Market {
  venue: PriceVenue;
  symbol: string;
  quote: string;
  /** The pair does not trade any more: its history is used, its last trade is no current price. */
  delisted?: boolean;
}

/**
 * How an asset is priced. In asset.price_ref_json it is the user's mapping from Settings (a CoinGecko id), which always
 * wins; in asset.auto_price_json it is what the server found by itself.
 */
export interface PriceRef {
  coingeckoId?: string;
  /** Exchange pairs of this asset, at most one per exchange. */
  markets?: Market[];
  /** A USD stablecoin: worth 1 USD (the USD rate of the day) where CoinGecko has no price. */
  usdPeg?: boolean;
  /** ISO currency code for fiat assets priced by Frankfurter (e.g. "EUR"). */
  fiat?: string;
  /** Funds: the public price of the day by ISIN. */
  isin?: string;
}

/** The price source the server resolved for an asset without a user mapping (DESIGN.md 2.4). */
export interface AutoPrice {
  /** Null: no source found (see `note`). */
  ref: PriceRef | null;
  /** Why nothing was found, or which candidate was left out and why. */
  note: string | null;
  resolvedAt: string;
  /** A CoinGecko key was configured when it was resolved (a key added later resolves again). */
  withCoingecko: boolean;
  /** The exchanges with listings the asset was held on then; another set resolves again. */
  heldOn: PriceVenue[];
  /** False when something was missing (a listing, CoinGecko, the held exchange's price): resolved again after a day. */
  settled: boolean;
}

export interface Asset {
  /** Identity, e.g. "BTC", "CHF", "USDC", "EVM:42161:0xabc...", "ISIN:<isin>". */
  id: string;
  /** Display only. */
  symbol: string;
  name: string;
  kind: AssetKind;
  decimals: number;
  priceRef: PriceRef | null;
  /** Price source found by the server; unused while `priceRef` (the user's mapping) is set. */
  autoPrice?: AutoPrice | null;
  hidden: boolean;
}

export interface Source {
  id: string;
  kind: SourceKind;
  name: string;
  /** Non-secret settings (addresses, xpubs). */
  config: Record<string, unknown>;
  /** True when encrypted secrets are stored. Secrets themselves never leave the server. */
  hasSecret: boolean;
  enabled: boolean;
  syncIntervalMin: number;
  createdAt: string;
}

export interface SyncState {
  sourceId: string;
  checkpoint: unknown | null;
  window: { from: string; to: string } | null;
  cursor: unknown | null;
  lastRunAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  /** Set when the last run stopped because the provider asked to wait: no automatic run before this time. */
  retryAt: string | null;
}

export interface Account {
  id: string;
  sourceId: string;
  externalId: string;
  /** As its source calls it: what mails, files and the feed know it by. */
  name: string;
  /** The name the user gave it (accountName). */
  label?: string | null;
  type: AccountType;
  /** e.g. "btc", "evm:1", "evm:42161"; null for exchanges. */
  chain: string | null;
  backfillComplete: boolean;
}

/** What an account is called on every page. */
export const accountName = ({ name, label }: Pick<Account, 'name' | 'label'>): string => label || name;

export interface Entry {
  id: string;
  accountId: string;
  externalId: string;
  time: string;
  groupId: string;
  kind: EntryKind;
  assetId: string;
  /** Signed decimal string. */
  amount: string;
  /** Chain-qualified, e.g. "btc:<hash>", "evm:1:<hash>". */
  txHash: string | null;
  /** Exact CHF value of the trade if the source reported it (always CHF, converted by the engine when needed). */
  quoteChf: number | null;
  note: string | null;
  /** Where a bank says the money went to or came from (see pairHint). */
  pair?: string | null;
  /** The asset an income comes from when it is paid in another one: a fund's dividend in money. */
  ofAsset?: string | null;
}

/** Note of what an account held before its first booking: no money that came in that day. */
export const HELD_BEFORE_NOTE = 'Held before the first booking';

/**
 * What a bank booking says about the other side of a transfer: the kind of source it belongs to, the last digits of the
 * card it was paid with, and the account (its external id). What is not known is empty.
 */
export const pairHint = (kind: SourceKind | null, card: string | null = null, account: string | null = null): string => [kind, card, account].map((part) => part ?? '').join(':');

export interface EntryOverride {
  entryId: string;
  kindOverride: EntryKind | null;
  /** Manual value in CHF (converted like quoteChf): of the whole trade on a trade leg (the first leg's counts), else of this entry. */
  chfValueOverride: number | null;
  ignored: boolean;
}

export type TransferLinkState = 'confirmed' | 'rejected';

/** A user decision about a transfer pair. Auto matches are never stored here. */
export interface TransferLink {
  outEntryId: string;
  inEntryId: string;
  state: TransferLinkState;
}

export interface BalanceSnapshot {
  accountId: string;
  assetId: string;
  time: string;
  amount: string;
  /** False when the source could not report a balance comparable with the entries (reconciliation "not available"). */
  aligned: boolean;
}

/** Price at the end of UTC day `day`, in CHF. Only real observations; gaps are filled at read time. */
export interface PriceDaily {
  assetId: string;
  day: string;
  chf: number;
  provider: string;
}

export interface PriceLatest {
  assetId: string;
  chf: number;
  time: string;
  provider: string;
}

// ---- Engine output rows (one set per display currency) ----

export interface DailyPosition {
  currency: DisplayCurrency;
  day: string;
  accountId: string;
  assetId: string;
  quantity: string;
  /** null when the asset has no price for this day. */
  value: number | null;
  cost: number;
}

export interface RealizedEvent {
  currency: DisplayCurrency;
  entryGroup: string;
  time: string;
  accountId: string;
  assetId: string;
  quantity: string;
  proceeds: number;
  cost: number;
  pnl: number;
  /** A fee that was lost, no sale. */
  fee: boolean;
}

/**
 * deposit/withdrawal: external flows (invested capital; adjustments count by sign).
 * income: staking, rewards, interest, airdrops.
 * fee_trade: of a trade or an open contract. fee_deposit, fee_withdrawal, fee_staking: what an exchange keeps of these.
 * fee_network: on-chain. fee_bank: of a bank or a broker, outside of trades.
 */
export type FeeKind = 'fee_trade' | 'fee_deposit' | 'fee_withdrawal' | 'fee_network' | 'fee_staking' | 'fee_bank';
export type FlowKind = 'deposit' | 'withdrawal' | 'income' | FeeKind;

/** One flow of one entry (daily totals are sums over these rows). */
export interface DailyFlow {
  currency: DisplayCurrency;
  day: string;
  accountId: string;
  assetId: string;
  /** The entry that caused the flow. */
  entryId: string;
  kind: FlowKind;
  /**
   * Quantity that flowed (positive decimal string). Can be less than the entry amount, e.g. the leftover of a
   * withdrawal that was partly a transfer.
   */
  quantity: string;
  /**
   * Signed like its effect on net invested: deposit positive, withdrawal negative. Income and fees positive.
   * null when the asset had no price that day (the flow is kept, the affected days are incomplete).
   */
  value: number | null;
}

/** Upper limit for any password (also for a login attempt), so nobody can make the server hash megabytes. */
export const MAX_PASSWORD_LENGTH = 1000;
/** Shortest password that can be set (CLI and first-run setup), counted as a person counts characters. */
export const MIN_PASSWORD_LENGTH = 16;
