// Engine (DESIGN.md 2.5). Pure functions: no database, no clock, no network.
// recompute() runs once per display currency; prices come in that currency (see prices/index.ts pricesInCurrency).
import type {
  Account,
  Asset,
  DailyFlow,
  DailyPosition,
  DisplayCurrency,
  Entry,
  RealizedEvent,
  SourceKind,
  TransferLink,
} from '@wealthview/shared';
import type { PositionTable } from './positions';
import { replay, type ReplayState } from './replay';

/** An entry with its user override already applied (ignored entries are left out by the caller). */
export interface EngineEntry extends Entry {
  /** Manual CHF value of the entry's group; converted to the display currency like quoteChf. */
  chfValueOverride: number | null;
}

/**
 * Daily price of an asset in the display currency, end of UTC day. The engine fills gaps with the last known price.
 * (USD prices from pricesInCurrency() have no gaps up to `today`, so each day uses its own FX rate.)
 */
export interface EnginePrice {
  assetId: string;
  day: string;
  price: number;
}

/** Latest price in the display currency; values entries of `today`. */
export interface EngineLatestPrice {
  assetId: string;
  price: number;
  time: string;
}

/** The kind of source of each account, and its id there. */
export type AccountPlaces = ReadonlyMap<string, { kind: SourceKind; externalId: string }>;

export interface EngineInput {
  currency: DisplayCurrency;
  /** Last UTC day to compute (today, or the demo end day). */
  today: string;
  assets: Asset[];
  /** Includes the transit account. */
  accounts: Account[];
  entries: EngineEntry[];
  /** What a bank says about the other side of a transfer names an account by these. */
  places?: AccountPlaces;
  /** User decisions from transfer_link (confirmed first, rejected never matched). */
  userLinks: TransferLink[];
  /**
   * Prices in `currency`. The display currency itself has price 1 and needs no rows. The CHF asset has rows in a
   * USD run, so CHF amounts (fiat legs, quoteChf, chfValueOverride) are converted at the rate of their day.
   */
  prices: EnginePrice[];
  latest: EngineLatestPrice[];
}

export interface AutoTransferLink {
  outEntryId: string;
  inEntryIds: string[];
  method: 'bank' | 'hash' | 'amount';
  /** out minus the sum of in (decimal string). */
  leftover: string;
  /** How the leftover was booked. */
  leftoverAs: 'none' | 'fee' | 'withdrawal';
}

export interface TransferCandidate {
  outEntryId: string;
  /** Deposits that match equally well; the user decides in the review list. */
  inEntryIds: string[];
  /**
   * Set for a group: every withdrawal (one account, `outEntryId` first) that may have paid the one deposit in
   * `inEntryIds` together. The user confirms or rejects them together.
   */
  outEntryIds?: string[];
}

export interface OversoldAccount {
  accountId: string;
  assetId: string;
  /** Quantity sold beyond the account's holdings (decimal string). */
  quantity: string;
  firstTime: string;
  /** The entry that first went below zero (to link it in the review list). */
  firstEntryId: string;
}

export interface UnbalancedInternalGroup {
  groupId: string;
  assetId: string;
  /** Residual booked as adjustment (decimal string). */
  residual: string;
}

/** Content of engine_meta (one row per key and currency). */
export interface EngineMeta {
  autoLinks: AutoTransferLink[];
  reviewCandidates: TransferCandidate[];
  oversold: OversoldAccount[];
  /** Assets whose P/L is incomplete (unvalued trades, unpriced while held). */
  incompleteAssets: string[];
  /** Days with unpriced holdings or unvalued trades; excluded from the identity check. */
  incompleteDays: string[];
  /** Days with an invalid Modified Dietz return; every range containing one shows "not available". */
  invalidReturnDays: string[];
  unbalancedInternalGroups: UnbalancedInternalGroup[];
}

export interface EngineResult {
  currency: DisplayCurrency;
  /**
   * One row per day, account and asset for every day whose end-of-day quantity is not zero, from the first holding
   * up to `today` (dense, no gaps). No rows for zero quantities, so "value on day D" = sum of the rows of day D.
   * The transit account is included.
   */
  positions: DailyPosition[];
  /** The same rows packed, when the engine has them so: what the server stores and reads (an object per row is slow). */
  table?: PositionTable;
  /** One row per disposal. */
  realized: RealizedEvent[];
  /** One row per entry and flow kind (external flows, income, fees). */
  flows: DailyFlow[];
  meta: EngineMeta;
  /** What the next run needs to start at the first day that changed. */
  state?: ReplayState;
}

/**
 * Recompute for one display currency: replays every entry in time order (see replay.ts). With the result of the run
 * before (`previous`, same currency) it goes on from there: days before the first change are taken over, and the result
 * is the same as a full run's.
 */
export function recompute(input: EngineInput, previous?: EngineResult): EngineResult {
  return replay(input, {}, previous);
}

// ---- Range statistics (DESIGN.md 2.5). Pure functions used by the API on the stored daily totals. ----

/** End-of-day portfolio value V_d (null when not fully valued) and external flows F_d of one day. */
export interface DayTotal {
  day: string;
  value: number | null;
  flow: number;
}

/** Daily Modified Dietz return; null = invalid day (left out of range statistics: the index stays flat that day). */
export interface DayReturn {
  day: string;
  r: number | null;
}

export { dailyReturns, MATERIAL_VALUE, rangeReturn } from './returns';
