// Request/response DTOs for every /api route, plus the route table that server and web share.
// Money values are numbers in the response's `currency`; market prices per unit are in `AssetRow.priceCurrency`.
// Percent values are fractions (0.05 = 5 %).
// `null` means "not available" (missing prices, invalid return days, no data).
import type { ConfigField, EntryPage, FundWithoutPlan, MailboxStatus, RecognizedWallet, TestResult } from './connector';
import type {
  Account,
  AssetKind,
  DisplayCurrency,
  DisplayMode,
  EntryKind,
  EntryOrigin,
  EntryOverride,
  Source,
  SourceKind,
  TransferLink,
  TransferLinkState,
} from './model';
import type { SavedView, ViewGroup, ViewItem, ViewQuery } from './views';
import type { PlanAnswer, PlanCostInput, PlanFeedResponse, PlanGoalInput, PlanMessagesResponse, PlanResponse, PlanSettingsInput, ShopAnswerRequest, ShopAnswerResponse, UnknownShopsResponse } from './plan';

// ---- Common ----

export const RANGE_KEYS = ['1W', '1M', '3M', 'YTD', '1Y', '3Y', 'ALL', 'custom'] as const;
export type RangeKey = (typeof RANGE_KEYS)[number];
/** The ranges with a name of their own (everything but picked days). */
export type PresetRange = Exclude<RangeKey, 'custom'>;
export const PRESET_RANGES = RANGE_KEYS.filter((key): key is PresetRange => key !== 'custom');

/**
 * Query of every analytics route. `from`/`to` (days) only with range=custom. Defaults: ALL, and the currencies of the
 * saved display mode.
 */
export interface RangeQuery extends ViewQuery {
  range?: RangeKey;
  from?: string;
  to?: string;
  /** Currency of the user's amounts. */
  currency?: DisplayCurrency;
  /**
   * Currency of market prices per unit (price, average buy price, price changes, price chart, trade marks); used by
   * the overview, assets and asset routes. Default: `currency` when that is given, else the saved display mode.
   */
  priceCurrency?: DisplayCurrency;
  /** `before`: gains and returns as if no fee had been paid. Default: after fees. */
  fees?: FeeMode;
}

export const FEE_MODES = ['after', 'before'] as const;
export type FeeMode = (typeof FEE_MODES)[number];

export interface CurrencyQuery extends ViewQuery {
  currency?: DisplayCurrency;
}

export interface RangeInfo {
  key: RangeKey;
  from: string;
  to: string;
}

/** Common head of every analytics response. */
export interface AnalyticsBase {
  currency: DisplayCurrency;
  range: RangeInfo;
  /** The first and the last day there is something to show of: what a custom range can pick. */
  days: { first: string; last: string };
  /** `before`: the gains are those before fees. */
  gains?: FeeMode;
  /** Time the numbers refer to (latest price time). */
  asOf: string;
  /** The view the numbers are of, with the names of what was taken out; missing: all. */
  view?: { group: ViewGroup | null; without: { key: ViewItem; label: string }[] };
}

export interface ValueChange {
  value: number | null;
  pct: number | null;
}

/** A gain over a span, with a percent that always has the sign of the gain. */
export interface RangeChange extends ValueChange {
  /**
   * Gain as a share of the money put in over the span: the value at its start plus the highest total of net inflows
   * reached in it (at least 0). Same sign as `value`, never below -100 % without debt. Null when no money was in it.
   * `pct` stays the figure it was (TWR or gain / invested).
   */
  pctOfMoneyIn: number | null;
}

/** Column-oriented time series (one day axis, several series), ready for uPlot. */
export interface TimeSeries {
  days: string[];
  series: { key: string; label: string; values: (number | null)[] }[];
}

/** One row of a horizontal bar list. `share` is a fraction of the total. */
export interface BarRow {
  /** Id of what the row shows: the asset id in per-asset lists (rows link to the asset page), else a source id or kind. */
  key: string;
  label: string;
  value: number;
  share: number | null;
}

export type WarningKind =
  | 'unpriced'
  | 'stale_price'
  | 'reconciliation'
  | 'sync_failed'
  | 'incomplete_history'
  | 'oversold'
  | 'transfer_review'
  | 'unbalanced_internal'
  | 'access_ends'
  | 'master_key';

export interface Warning {
  kind: WarningKind;
  message: string;
  /** Id of the affected asset, source, account or entry, if any. */
  ref: string | null;
}

export interface OkResponse {
  ok: true;
}

// ---- Health and auth ----

export interface HealthResponse {
  version: string;
  demo: boolean;
  /** A fresh instance without a password: the web app shows the first-run setup (needs the code from the log). */
  setupRequired: boolean;
  /** A passkey for the address this was asked at can log in. */
  passkeys: boolean;
}

export interface LoginRequest {
  password: string;
}

/** First-run setup (fresh instance, no password yet): the setup code from the container log and the new password. Once a password exists the route answers 404. */
export interface SetupRequest {
  code: string;
  password: string;
}

export interface SessionResponse {
  authenticated: true;
  expiresAt: string;
}

// ---- Two-factor login (optional TOTP, DESIGN.md 4) ----

/** Answer of `login` when two-factor login is on: no session yet, the code step with this challenge completes it. */
export interface TwoFactorRequiredResponse {
  twoFactorRequired: true;
  /** Valid for 5 minutes and at most 3 wrong codes. */
  challenge: string;
}

export type LoginResponse = OkResponse | TwoFactorRequiredResponse;

export interface LoginCodeRequest {
  challenge: string;
  /** 6 digits from the authenticator app, or a recovery code. */
  code: string;
}

export interface TwoFactorStatusResponse {
  enabled: boolean;
  /** Unused recovery codes (0 while off). */
  recoveryCodesLeft: number;
  /** False when the server has no master key (WV_MASTER_KEY_FILE): the secret cannot be stored. */
  available: boolean;
}

/** A new secret, not active until confirmed with a code. */
export interface TwoFactorStartResponse {
  /** Base32, for typing into the app by hand. */
  secret: string;
  /** otpauth:// address, for the QR code. */
  uri: string;
}

export interface TwoFactorConfirmRequest {
  /** The secret from the start answer, so a setup started again elsewhere is noticed instead of failing as a wrong code. */
  secret: string;
  code: string;
}

/** Shown once; only their hashes are stored. */
export interface TwoFactorConfirmResponse {
  recoveryCodes: string[];
}

export interface TwoFactorDisableRequest {
  password: string;
  /** 6 digits from the app, or a recovery code. */
  code: string;
}

// ---- Passkeys and the browser lock (DESIGN.md 4) ----

export interface Passkey {
  id: string;
  /** Where it was added: "Chrome on Windows". */
  name: string;
  /** The address it works at; a passkey belongs to one. */
  host: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Seconds a browser may be closed or out of focus before it has to log in again. */
export const LOCK_SECONDS = [30, 60, 300, 900, 3600, 28_800, 86_400] as const;

export interface SecurityResponse {
  passkeys: Passkey[];
  /** One of LOCK_SECONDS; null: the login lasts 30 days. Browsers only, the Android app locks itself. */
  lockSeconds: number | null;
}

export interface LockRequest {
  seconds: number | null;
}

/** What the browser needs to make a passkey (options of navigator.credentials.create, as JSON). */
export interface PasskeyStartResponse {
  options: {
    challenge: string;
    rp: { id: string; name: string };
    user: { id: string; name: string; displayName: string };
    pubKeyCredParams: { type: 'public-key'; alg: number }[];
    excludeCredentials: { type: 'public-key'; id: string }[];
    authenticatorSelection: { residentKey: 'required'; userVerification: 'required' };
    attestation: 'none';
    timeout: number;
  };
}

/** Fields of the browser's answer (PublicKeyCredential.toJSON), base64url. */
export interface AddPasskeyRequest {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  /** SubjectPublicKeyInfo. */
  publicKey: string;
}

/** What the browser needs to log in with a passkey (options of navigator.credentials.get, as JSON). */
export interface PasskeyLoginStartResponse {
  options: { challenge: string; rpId: string; userVerification: 'required'; timeout: number };
}

export interface PasskeyLoginRequest {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

// ---- Analytics ----

/** What a row of the lists stands for: an asset, or the money of one currency on one account. */
export interface HoldingPlace {
  /** The view it belongs to. */
  group: ViewGroup;
  /** Of money: its account. Null: an asset, wherever it lies. */
  account: { id: string; name: string; provider: string; sourceKind: SourceKind | null } | null;
}

/**
 * A row of the overview: its share of the net worth and what it made in the range. The key is the asset, or cashItem for
 * money.
 */
export interface AllocationRow extends BarRow, HoldingPlace {
  name: string;
  /** Gain or loss since yesterday and in the range: price moves, sales and income, less fees. */
  gainToday: number;
  gain: number;
  /** `gain` as a share of what it was worth when the range began and what was put into it since; null for money. */
  pct: number | null;
}

export interface OverviewResponse extends AnalyticsBase {
  tiles: {
    netWorth: number;
    /** `day`: the last one with prices, when everything in the view waits for the next. */
    changeToday: RangeChange & { day: string | null };
    /** pct: time-weighted return of the range. */
    changeRange: RangeChange;
    netInvested: number;
    /** pct: total P/L / net invested (null when net invested is not positive); pctOfMoneyIn over all time. */
    totalPnl: RangeChange;
    /** Of prices, held and sold, before fees. With `income` and less `feesPaid` it is totalPnl (after fees). */
    priceGain: number;
    unrealizedPnl: number;
    /** Of sales, without the fees lost outside of trades. */
    realizedPnl: number;
    income: number;
    /** All fees, those within trades too. */
    feesPaid: number;
  };
  /** The gain of every preset range, whatever range was asked for: the percents on the range pills. */
  ranges: Record<PresetRange, Pick<RangeChange, 'value' | 'pctOfMoneyIn'>>;
  /** Series keys: netWorth, netInvested. */
  chart: TimeSeries;
  /** Held assets and money per account with a value, largest first. */
  allocationByAsset: AllocationRow[];
  allocationBySource: BarRow[];
  /** The percent of the range for the kinds of assets in the view, as on Investments. */
  groups: { group: ViewGroup; pct: number }[];
  /** Sources and assets hidden by the filter (Settings), left out of every number. */
  hidden: string[];
  warnings: Warning[];
}

export interface AssetRow {
  assetId: string;
  symbol: string;
  name: string;
  kind: AssetKind;
  quantity: string;
  /**
   * Currency of `price`, `avgBuyPrice` and `change24h` to `change1y` (and on the asset page of the price chart and the
   * trade marks): the request's price currency. Fiat money keeps the response's `currency`: its price is the exchange
   * rate into the user's money, not a market price.
   */
  priceCurrency: DisplayCurrency;
  price: number | null;
  /** Day of the price used (older than 3 days = stale). */
  priceDay: string | null;
  priceStale: boolean;
  /** Its price source is switched off in Settings: the price stays the last one. */
  priceOff?: true;
  value: number | null;
  share: number | null;
  avgBuyPrice: number | null;
  costBasis: number;
  unrealizedPnl: ValueChange;
  realizedPnl: number;
  /** All it ever made: `priceGain` and `income`, less `fees` (unless the request asks for gains before fees). */
  gain: ValueChange;
  priceGain: number | null;
  income: number;
  /** All fees paid for it, wherever they were charged. */
  fees: number;
  change24h: number | null;
  /** The day `change24h` is of instead (against the price before it), for a fund or share without a price of today. */
  changeDay: string | null;
  change7d: number | null;
  change30d: number | null;
  change1y: number | null;
  unpriced: boolean;
  /** P/L incomplete (oversold account, restricted history or unvalued trades). */
  incomplete: boolean;
  hidden: boolean;
}

/** `account`: the row is only the money on it. */
export type HoldingRow = AssetRow & HoldingPlace;

export interface AssetsResponse extends AnalyticsBase {
  rows: HoldingRow[];
}

/** An asset next to another one in the list of Assets (largest value first). */
export interface AssetNeighbour {
  assetId: string;
  symbol: string;
}

export interface AssetDetailResponse extends AnalyticsBase {
  asset: AssetRow;
  /** The assets before and after this one; null at the ends of the list and for an asset not held any more. */
  previous: AssetNeighbour | null;
  next: AssetNeighbour | null;
  /** The price change of every preset range (fraction), whatever range was asked for: the percents on the range pills. */
  priceChanges: Record<PresetRange, number | null>;
  /** Series keys: price, avgBuyPrice. In `asset.priceCurrency`, like the trade marks' prices. */
  priceChart: TimeSeries;
  markers: { time: string; side: 'buy' | 'sell'; quantity: string; price: number | null }[];
  /** Series key: quantity (as number, for the chart). */
  quantityChart: TimeSeries;
  holdingsByAccount: {
    accountId: string;
    accountName: string;
    sourceName: string;
    sourceKind: SourceKind | null;
    quantity: string;
    value: number | null;
    incomplete: boolean;
  }[];
  /** Interest, dividends or rewards of all years, newest first. */
  incomePerYear: { year: string; value: number }[];
  /** Only of a fund or a share. */
  fund: FundFacts | null;
}

export interface FundFacts {
  isin: string | null;
  /** In the range, newest first. `paid`: what was given for it; null: not known. `heldBefore`: there before the first booking. */
  purchases: { time: string; accountName: string; quantity: string; paid: number | null; heldBefore: boolean }[];
  savingsPlan: { amount: string; currency: string; dayOfMonth: number; next: string } | null;
}

/** The money of one currency on one account. Everything at its value of the day. */
export interface AccountDetailResponse extends AnalyticsBase, HoldingPlace {
  assetId: string;
  symbol: string;
  quantity: string;
  value: number | null;
  /** Series key: balance. */
  chart: TimeSeries;
  /** What came in and went out, moves between own accounts too; not what was there before the first booking, nor a correction to the balance of the broker. */
  monthly: { month: string; inflow: number; outflow: number }[];
  inflow: number;
  outflow: number;
  interest: number;
  /** Part of `outflow`. */
  fees: number;
  reconciliation: ReconciliationRow | null;
}

export interface InvestmentRow extends HoldingPlace {
  assetId: string;
  symbol: string;
  name: string;
  quantity: string;
  value: number | null;
  /** All it made so far, with its dividends; null for cash. Value and dividends less `paidIn`. */
  gain: number | null;
  pct: number | null;
  /** Less what was taken out again. */
  paidIn: number | null;
  /** As in AssetRow. */
  unpriced: boolean;
  priceStale: boolean;
  priceOff?: true;
  incomplete: boolean;
}

/** What coins, funds and shares made; no money at a bank counts. */
export interface InvestmentsResponse extends AnalyticsBase {
  /** Of the range. `pct`: of the money put in. */
  gain: { value: number; pct: number | null };
  /** value - before + dividends + fees - paidIn = gain. `before`: the value when the range began; `fees`: only before fees. */
  sum: { value: number; before: number; dividends: number; fees: number; paidIn: number };
  /** The percent of every preset range: on the range pills. */
  ranges: Record<PresetRange, number | null>;
  /** Series keys: value, paidIn. */
  chart: TimeSeries;
  /** What is held, all time, the largest first. */
  rows: InvestmentRow[];
  /** What crypto and funds made all time, of the money put in (as on the Overview); a kind without any is not in it. */
  groups: { group: ViewGroup; pct: number }[];
  /** The gain that is in no row: of what was sold, and of cash. */
  rest: number;
  years: { year: string; gain: number }[];
  /** The sources of what is held. */
  counted: { name: string; kind: SourceKind | null; sourceId: string }[];
}

/** What money at the banks did: earned, spent on what, put into investments. Moves between own accounts are none of it. */
export interface MoneySums {
  in: number;
  out: number;
  invested: number;
  returned: number;
  interest: number;
  fees: number;
}

export interface MoneyResponse extends AnalyticsBase {
  /**
   * `out`: spent, without what was invested. `invested`: put into investments; `returned`: what came back from them. Together
   * they are every franc that reached or left the banks.
   */
  tiles: MoneySums;
  monthly: ({ month: string } & MoneySums)[];
  /** Spent per month and category; together they are `out`. What a shop gave back is taken off. */
  spending: { month: string; category: string; value: number }[];
  categories: SpendingCategory[];
}

/** In place of a category: money put into investments, or back from them. */
export const INVESTED = 'invested';

/** In the order they are listed. */
export interface SpendingCategory {
  id: string;
  name: string;
  /** Made by the user: it can be deleted. */
  own: boolean;
}

export interface SpendingCategoriesResponse {
  categories: SpendingCategory[];
  /** Words can be written instead of a category: an AI is set up. */
  words: boolean;
}

// ---- Management ----

export interface TransactionsQuery extends ViewQuery {
  currency?: DisplayCurrency;
  source?: string;
  account?: string;
  asset?: string;
  /** Effective kind (overrides and transfer matches applied). */
  kind?: EntryKind;
  /** First and last UTC day (YYYY-MM-DD), both included. */
  from?: string;
  to?: string;
  /** Use the calendar days displayed in the transactions list instead of UTC. */
  swissDays?: '1';
  /** Free text over asset, note, tx hash, external id. */
  q?: string;
  /** What bank bookings were spent on, or INVESTED. */
  category?: string;
  offset?: number;
  limit?: number;
}

export interface TransactionRow {
  entryId: string;
  time: string;
  groupId: string;
  sourceId: string;
  sourceName: string;
  /** Null for the transit account (no source). */
  sourceKind: SourceKind | null;
  accountId: string;
  accountName: string;
  /** Effective kind (override applied; transfer_in/out when matched). */
  kind: EntryKind;
  /** Kind as stored by the connector. */
  originalKind: EntryKind;
  assetId: string;
  symbol: string;
  amount: string;
  value: number | null;
  txHash: string | null;
  /** The text of the source. */
  note: string | null;
  /** What the user wrote about it; all entries of one operation have the same. */
  userNote: string | null;
  override: EntryOverride | null;
  /** Matched transfer: the other side(s); a batched withdrawal can pay several deposits. */
  transfer: { otherEntryIds: string[]; state: 'auto' | 'confirmed'; /** Of a withdrawal: what got lost on the way, a fee. */ fee?: string } | null;
  /** Made by the user (manual entry) or imported from a file; null for entries of a connector. */
  origin: EntryOrigin;
  /** Booking of a bank: who it was with. */
  party: BankParty | null;
  /** A fund's dividend: the fund. */
  ofSymbol: string | null;
  /** What a bank booking was spent on; null: no spending. */
  category: string | null;
}

/** How money moved at a bank. */
export type PartyWay = 'card' | 'twint' | 'standing' | 'bill' | 'cash' | 'salary' | 'transfer' | 'interest' | 'fee';

export interface BankParty {
  name: string;
  /** The name as the bank wrote it, when that is not `name`: what the user said about it is kept under this one. */
  key?: string;
  by: PartyWay;
}

/** What belongs together: a purchase with its payment and its fees, both sides of a transfer, the rewards of a day. */
export interface Operation {
  time: string;
  /** Newest first. */
  rows: TransactionRow[];
}

export interface OperationsResponse {
  currency: DisplayCurrency;
  /** Operations, not entries. */
  total: number;
  offset: number;
  /** The kinds that occur in the view, whatever is filtered. */
  kinds: EntryKind[];
  operations: Operation[];
}

export interface TransactionsResponse {
  currency: DisplayCurrency;
  total: number;
  offset: number;
  rows: TransactionRow[];
}

/** The longest note of the user on a booking. */
export const MAX_NOTE = 200;

/** An operation may have several notes when the entries were linked later. */
export const operationNote = (notes: (string | null | undefined)[]) => [...new Set(notes.filter(Boolean))].join(' · ');

export interface SetOverrideRequest {
  kindOverride: EntryKind | null;
  chfValueOverride: number | null;
  ignored: boolean;
}

export interface OverrideResponse {
  override: EntryOverride;
}

/** What a manual entry records. `buy` and `sell` trade against CHF; `transfer` moves between two own accounts. */
export const MANUAL_KINDS = ['income', 'buy', 'sell', 'deposit', 'withdrawal', 'fee', 'transfer'] as const;
export type ManualKind = (typeof MANUAL_KINDS)[number];

/** An account of a manual entry: an existing one by id, or a new manual account by its name. */
export type ManualAccountRef = { id: string } | { newName: string };
/** An asset of a manual entry: a stored one by id, or a new coin by its ticker symbol. */
export type ManualAssetRef = { id: string } | { newSymbol: string };

export interface ManualEntryRequest {
  /** Swiss wall-clock time, "YYYY-MM-DDTHH:mm" (seconds optional). */
  localTime: string;
  kind: ManualKind;
  account: ManualAccountRef;
  /** Only for `transfer`: the account that receives it (`account` sends it). */
  toAccount?: ManualAccountRef | null;
  asset: ManualAssetRef;
  /** Positive decimal. */
  quantity: string;
  /** CHF value of the whole entry (price paid or received for buy and sell, where it is required); null = market value. */
  chfValue: number | null;
  note: string | null;
}

export interface ManualEntryResponse {
  /** Id of the manual entry (all its legs share the group `manual:<id>`). */
  id: string;
  request: ManualEntryRequest;
}

export interface ManualOptionsResponse {
  /** Accounts a manual entry can be booked on (the transit account and repeated accounts left out). */
  accounts: { id: string; name: string; sourceName: string; manual: boolean }[];
  assets: { id: string; symbol: string; name: string }[];
}

export interface TransferReviewResponse {
  currency: DisplayCurrency;
  /**
   * Ambiguous auto-match candidates: one withdrawal and the deposits it could belong to. `group` (else null): every
   * withdrawal of one account (`out` first) that may have paid the one deposit in `options` together; they are
   * confirmed or rejected together (setTransferGroup).
   */
  candidates: { out: TransactionRow; options: TransactionRow[]; group: TransactionRow[] | null }[];
  /** Stored user decisions. */
  links: { link: TransferLink; out: TransactionRow; in: TransactionRow }[];
  /**
   * Accounts that disposed more than they held (DESIGN.md 2.5: usually an unmatched transfer or missing history), also
   * when no transfer candidate exists. From engine_meta `oversold`.
   */
  oversold: OversoldRow[];
}

export interface OversoldRow {
  accountId: string;
  accountName: string;
  sourceName: string;
  assetId: string;
  symbol: string;
  /** Quantity disposed beyond the holdings (decimal string). */
  quantity: string;
  /** First time the account went below zero. */
  firstTime: string;
  /** The entry that first went below zero. */
  firstEntryId: string;
}

export type SetTransferLinkRequest = TransferLink;

/** Several withdrawals of one account that paid one deposit together, stored as one pair each in one step. */
export interface SetTransferGroupRequest {
  outEntryIds: string[];
  inEntryId: string;
  state: TransferLinkState;
}

export interface ConnectorInfo {
  kind: SourceKind;
  displayName: string;
  configFields: ConfigField[];
  /** Reads files the user picks (importSource). */
  readsFiles: boolean;
  /** The server makes the key pair (publicKey), the private part never leaves it. */
  makesKey: boolean;
}

export interface ConnectorsResponse {
  connectors: ConnectorInfo[];
  /** Where a bank sends the user back to (WV_PUBLIC_URL); null: not set. */
  returnUrl: string | null;
}

/** 'waiting': the provider refused for a while (rate limit, no answer); the stored data stays valid. */
export type SourceStatus = 'ok' | 'error' | 'waiting' | 'syncing' | 'never' | 'disabled';

export interface SourceDto extends Source {
  status: SourceStatus;
  lastRunAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  /** While 'waiting': when the scheduler tries again (the provider's pause or the next interval, the later one). */
  nextTryAt: string | null;
  progress: NonNullable<EntryPage['progress']> | null;
  entriesCount: number;
  accounts: Account[];
  /** Names of the secret fields that are stored, never their values. */
  storedSecrets: string[];
  /** Only for a bank the user has to allow (startConsent): until when it is allowed; null: not yet. */
  consent?: { validUntil: string | null };
  /** Funds whose purchases nobody knows yet: the setup asks for their savings plans. */
  fundsWithoutPlan?: FundWithoutPlan[];
  /** Only for a source that reads the mails of a bank. */
  mailbox?: MailboxStatus;
  /** Plain notes for the user that are no error: an account another source reads too, data the source cannot read. */
  notes: string[];
}

export interface SourcesResponse {
  sources: SourceDto[];
}

export interface SourceResponse {
  source: SourceDto;
}

export interface CreateSourceRequest {
  kind: SourceKind;
  name: string;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  syncIntervalMin?: number;
  /** With the private part of the key the server made for this kind (publicKey). */
  ownKey?: boolean;
  /** A first file of the bank, read at once: without it nothing is stored. */
  file?: { name: string; data: string };
}

/** Omitted fields stay unchanged. A secret field that is sent replaces the stored value. */
export interface UpdateSourceRequest {
  name?: string;
  config?: Record<string, unknown>;
  secrets?: Record<string, string>;
  /** See CreateSourceRequest. */
  ownKey?: boolean;
  /** Secret fields to forget; only those a source works without. */
  removeSecrets?: string[];
  enabled?: boolean;
  syncIntervalMin?: number;
}

export type TestSourceResponse = TestResult;

export interface SyncStartedResponse {
  started: boolean;
  message: string | null;
}

/** Enough for many years of bookings. */
export const MAX_SOURCE_FILE_MB = 20;

/** A file the user picked for a source; `data` is base64. */
export interface ImportSourceRequest {
  name: string;
  data: string;
}

export interface ImportSourceResponse {
  source: SourceDto;
  /** New entries; 0 when all of them were known already. */
  added: number;
}

/** A file of any source: whose it is the server finds out, and makes the source when there is none yet. */
export interface ImportFileResponse extends ImportSourceResponse {
  created: boolean;
}

/** The public part of the key pair waiting for a new source of this kind: the same one until a source uses it. */
export interface PublicKeyResponse {
  publicKey: string;
}

export interface RecognizeWalletResponse {
  found: RecognizedWallet[];
}

/** The bank's page where the user allows the access. */
export interface ConsentResponse {
  url: string;
}

/** The bookings of one account for another service of the user's own server (WV_FEED_ACCOUNT). */
export interface AccountFeedResponse {
  account: string;
  currency: string;
  /** Oldest first; `id` never changes, whichever way a booking came in. */
  bookings: {
    id: string;
    /** Swiss day it was booked. */
    day: string;
    /** Signed decimal. */
    amount: string;
    /** Name of the user's own account on the other side; null: somebody else, or not known. */
    ownAccount: string | null;
  }[];
  /** The newest balance the bank named; null before the first file. */
  balance: { amount: string; time: string } | null;
  /** False when a booking is missing (the bookings do not add up to the balance) or the last sync failed. */
  complete: boolean;
}

/** `started`: how many sources began to sync (not those already syncing or switched off). */
export interface SyncAllResponse {
  started: number;
}

export interface ReconciliationRow {
  accountId: string;
  accountName: string;
  sourceName: string;
  /** Null only if the account's source is gone (the account normally goes with it). */
  sourceKind: SourceKind | null;
  assetId: string;
  symbol: string;
  computed: string;
  reported: string | null;
  difference: string | null;
  status: 'ok' | 'drift' | 'unavailable';
  snapshotTime: string | null;
  /** What the balance leaves out, for an account whose source does not say it. */
  note: string | null;
}

export interface ReconciliationResponse {
  rows: ReconciliationRow[];
}

export interface AssetSettingRow {
  assetId: string;
  symbol: string;
  name: string;
  kind: AssetKind;
  /** The user's mapping (null: none; the server's own choice is in `priceSources`). */
  coingeckoId: string | null;
  unpriced: boolean;
  hidden: boolean;
  /** "manual": the user's mapping; "auto": chosen by the server (found automatically, fiat, stablecoin); "none": no source. */
  priceOrigin: 'manual' | 'auto' | 'none';
  /** The sources in the order they are asked, e.g. ["Binance SUIUSDT", "Kraken SUIUSD"]; empty for CHF and without a source. */
  priceSources: string[];
  /** Why there is no source, or which candidate was left out and why (automatic search only). */
  priceNote: string | null;
}

export interface BackupStatus {
  lastBackupAt: string | null;
  lastFile: string | null;
  count: number;
  lastError: string | null;
}

/** Who makes a category of the words the user writes about a shop. `own`: a server with the interface of OpenAI, for local models. */
export const AI_PROVIDERS = ['openai', 'anthropic', 'own'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
/** Small models are enough for one word. As of December 2026. */
export const AI_MODELS: Record<AiProvider, string> = { openai: 'gpt-6-luna', anthropic: 'claude-haiku-5-5', own: '' };
/** `server`: the operator has set one up (WV_AI_SOCKET), and it counts. The key is never part of it. */
export interface AiSettings {
  state: 'off' | 'on' | 'server';
  provider: AiProvider | null;
  /** Of an own one: up to and with /v1. */
  url: string | null;
  model: string | null;
  hasKey: boolean;
  /** Why it did not answer the last time, in plain words. */
  problem: string | null;
}
/** Tested before it is stored. `key` left out: the stored one stays. */
export interface UpdateAiRequest {
  provider: AiProvider;
  url?: string;
  model: string;
  key?: string;
}

/** A newer version of WealthView than the one running. */
export interface NewerVersion {
  version: string;
  /** What is new, one line each. */
  notes: string[];
  /** It, or one before it, closes a security hole. */
  security: boolean;
  url: string;
}
export interface VersionCheck {
  /** Whether it is asked for once a day; null: nobody to ask (demo, or source code that is not on GitHub). */
  check: boolean | null;
  /** Also versions that are still being tried out. */
  beta: boolean;
  newer: NewerVersion | null;
}
export interface VersionCheckRequest {
  check: boolean;
  beta: boolean;
}

/** `server`: the operator has set the key in a file (WV_COINGECKO_KEY_FILE), and it counts. The key itself is never sent. */
export interface CoingeckoSettings {
  state: 'off' | 'on' | 'server';
}
/** Tried before it is stored. */
export interface UpdateCoingeckoRequest {
  key: string;
}

export interface YahooSettings {
  on: boolean;
}

export interface SettingsResponse {
  updates: VersionCheck;
  ai: AiSettings;
  coingecko: CoingeckoSettings;
  /** Prices of funds and shares from Yahoo Finance; off: no request goes there. */
  yahoo: YahooSettings;
  /** Remembered display mode: the default of every request that names no currency. */
  displayMode: DisplayMode;
  /** @deprecated Currency of the amounts in that mode, for web code of 1.0.6 still open during the update. Remove in 1.0.8. */
  displayCurrency: DisplayCurrency;
  assets: AssetSettingRow[];
  /** `hidden`: left out of the statistics (see UpdateSourceSettingsRequest). */
  /** `minSyncIntervalMin`: the shortest interval the server accepts for the source. */
  sources: { sourceId: string; name: string; kind: SourceKind; syncIntervalMin: number; minSyncIntervalMin: number; enabled: boolean; hidden: boolean }[];
  backup: BackupStatus;
  /** The key WealthView made itself: `copied` once the user said so. null: the operator keeps it in a file of their own, or the demo. */
  masterKey: { copied: boolean } | null;
  /** `sourceUrl`: where the source code of this version is, for everybody who uses it (AGPL, section 13). */
  about: { version: string; demo: boolean; sourceUrl: string };
}

/** Edge lengths (pixels) every coin logo is kept in: an icon takes the smallest that fills its device pixels. */
export const LOGO_SIZES = [64, 128] as const;

/**
 * Coin logos the server keeps (fetched once from CoinGecko): symbol (upper case) to the address of its files, which
 * ends with `.<size>.webp` (a size of LOGO_SIZES). An empty address: two different held coins share the symbol, the
 * app shows no logo for it. Logos of the operator (server/src/logos/own.ts) are "OWN:KRAKEN" to their address; the mark of a
 * fund, share or contract is its symbol to what server/src/logos/issuers.ts says. Pictures the user picked are
 * "PICKED:<symbol>", "SOURCE:<id>" and "ACCOUNT:<id>" (server/src/logos/picked.ts).
 */
export interface LogosResponse {
  logos: Record<string, string>;
}
/** Largest picture the user can pick. */
export const LOGO_MAX_BYTES = 5 * 1024 * 1024;
export interface PickLogoRequest {
  /** "asset:<id>", "account:<id>" or "source:<id>". */
  target: string;
  /** The file, base64. */
  data: string;
}

export interface UpdateSettingsRequest {
  displayMode?: DisplayMode;
  /** @deprecated Sent by web code of 1.0.6 still open during the update; used when `displayMode` is missing. Remove in 1.0.8. */
  displayCurrency?: DisplayCurrency;
}

/** A CoinGecko coin id: lower-case words joined by single dashes, e.g. "bitcoin", "usd-coin". */
export const COINGECKO_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface UpdateAssetSettingsRequest {
  coingeckoId?: string | null;
  /** Left out of every statistic as if it did not exist; the tax report still counts it. */
  hidden?: boolean;
}

/** Hides a source from the statistics like a hidden asset; it keeps syncing and the tax report still counts it. */
export interface UpdateSourceSettingsRequest {
  hidden: boolean;
}

// ---- Android app updates ----

export interface AndroidManifestResponse {
  /** The app it is for: phones ignore an update of another one. Missing: written before there were several. */
  appId?: string;
  versionName: string;
  versionCode: number;
  sha256: string;
  size: number;
  notes: string;
  publishedAt: string;
}

// ---- Tax export (docs/TAX-EXPORT.md) ----

/**
 * The ESTV Kursliste of a tax year: loaded (stored on the server), loading (being fetched now), missing (not loaded
 * yet), not_published (ESTV has no year-end values for the year yet), failed (the last fetch or upload failed).
 */
export type KurslisteState = 'loaded' | 'loading' | 'missing' | 'not_published' | 'failed';

/**
 * The taxpayer as printed in the head of the Steuerauszug; stored on the server only (setting `tax_person`), never
 * logged. Empty texts print as blank lines to fill in by hand.
 */
export interface TaxPerson {
  lastName: string;
  firstName: string;
  address: string;
  /** "8000 Zürich". */
  postcodeCity: string;
  /** AHV number or the canton's taxpayer number (optional). */
  taxId: string;
}

/** Longest text of each TaxPerson field; the AHV or taxpayer number is shorter (it fits the head of page 1). */
export const TAX_PERSON_MAX_LENGTH = 60;
export const TAX_ID_MAX_LENGTH = 30;

/** Neutral file names of the downloads (no app name: the taxpayer hands them in). */
export function taxFileNames(year: number): { pdf: string; csv: string; bank: string; all: string } {
  return { pdf: `Steuerauszug_Krypto_${year}.pdf`, csv: `Transaktionen_Krypto_${year}.csv`, bank: `Fonds_Aktien_Konten_${year}.csv`, all: `Steuern_${year}.zip` };
}

/** Papers the user keeps for the tax return: the bill of the health insurance, the salary statement, any other. */
export const TAX_DOCUMENT_KINDS = ['health', 'salary', 'other'] as const;
export type TaxDocumentKind = (typeof TAX_DOCUMENT_KINDS)[number];
/** Biggest paper, in bytes. */
export const TAX_DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;
export const TAX_DOCUMENT_NAME_MAX = 80;

export interface TaxDocument {
  id: string;
  kind: TaxDocumentKind;
  /** As the user calls it; at first the name of the file, without its ending. */
  name: string;
  /** What its first bytes say. */
  type: 'pdf' | 'jpg' | 'png' | 'heic';
  size: number;
  addedAt: string;
  /** The clear name it is downloaded under, also in the zip: Krankenkasse_2026.pdf. */
  fileName: string;
}
export interface TaxDocumentsResponse {
  year: number;
  /** Oldest first. */
  documents: TaxDocument[];
}
/** `data`: the file as base64. */
export interface AddTaxDocumentRequest {
  kind: TaxDocumentKind;
  name: string;
  data: string;
}
export interface UpdateTaxDocumentRequest {
  name?: string;
  /** Moves it to another tax year. */
  year?: number;
}

/** What the tax screen shows for a year. No money amounts; the taxpayer's details are hidden in privacy mode. */
export interface TaxStatusResponse {
  year: number;
  /** Tax years to pick, newest first: from the first with entries, or ten years back, to the next one (its insurance bill comes in autumn). */
  years: number[];
  /** The year is over (Swiss time): only then a document can be made. */
  complete: boolean;
  kursliste: {
    state: KurslisteState;
    /** Download address, or "upload: <file name>". */
    source: string | null;
    importedAt: string | null;
    /** Coins and currencies with a year-end value in the stored list. */
    coins: number;
    currencies: number;
    /** Why it failed or is not published; null otherwise. */
    message: string | null;
  };
  /** Assets held at 31.12. whose value comes from the Kursliste, and the ones valued otherwise (with why). */
  matched: { symbol: string; name: string }[];
  /** `market`: valued with the app's market price of 31.12.; `none`: no rate at all. */
  missing: { symbol: string; reason: string; rate: 'market' | 'none' }[];
  /** Entries of the year per provider. */
  providers: { name: string; entries: number }[];
  /** What to check before handing the Steuerauszug in (German texts); empty when all is fine. */
  openPoints: string[];
  person: TaxPerson;
  /** Funds, shares and accounts at banks and brokers: a list of its own, never in the Steuerauszug. Empty until the year is over. */
  bank: TaxBankList;
}

export interface TaxBankList {
  securities: TaxSecurity[];
  accounts: TaxAccount[];
  /** The stored Kursliste was read before the app knew one of the securities: it has to be loaded again. */
  reload: boolean;
}

/** A fund or share held at the end of the tax year, or one that had an income in it. */
export interface TaxSecurity {
  name: string;
  isin: string;
  accountName: string;
  units: string;
  /** At 31 December, CHF; null without any price. */
  value: number | null;
  /** Per unit from the Kursliste, or the app's own price of that day. */
  source: 'kursliste' | 'market';
  /** Taxable income of the year by the Kursliste, before any tax and with what a fund kept; null: it does not say (yet). */
  income: number | null;
  /** Dividends the app has booked, in CHF. */
  received: number;
  /** 35 % Verrechnungssteuer was taken off: to be claimed back (column A of the form). */
  withheld: boolean;
  /** Units and value are worked out from a savings plan: the broker's own statement counts. */
  estimated: boolean;
}

export interface TaxAccount {
  name: string;
  sourceName: string;
  currency: string;
  balance: string;
  /** At the year-end rate, CHF; null without one. */
  value: number | null;
  /** Interest credited in the year, CHF. */
  interest: number;
  /** What a bank gave besides interest (a bonus), CHF. */
  bonus: number;
  /** As in TaxSecurity. */
  estimated: boolean;
}

/**
 * What the signed-in app needs before it shows its first page, in one answer instead of one request each: the demo
 * flag (health), the display mode (settings) and the coin logos (logos).
 */
export interface BootResponse {
  demo: boolean;
  displayMode: DisplayMode;
  logos: LogosResponse['logos'];
  views: ViewsResponse;
  /** Shown quietly at the settings; a security hole also on the overview. */
  newer: NewerVersion | null;
  /** The demo is shown inside a real WealthView, and the user can go back to it (leaveDemo). */
  demoLook: boolean;
  /** SecurityResponse.lockSeconds. */
  lockSeconds: number | null;
}

// ---- Views ----

export interface ViewsResponse {
  /** The fixed groups that hold or held something. */
  groups: ViewGroup[];
  /** Who the prices in each group come from ("CoinGecko"). */
  priceSources: Partial<Record<ViewGroup, string[]>>;
  /** Oldest first. */
  saved: SavedView[];
}

export type SaveViewRequest = Omit<SavedView, 'id'>;

export interface RenameViewRequest {
  name: string;
}

// ---- Route table ----

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/**
 * Every non-GET request carries a JSON body with content-type application/json (`{}` when the route takes none),
 * so the server can reject any other POST/PUT/DELETE (CSRF rule, DESIGN.md 4). The web client does this.
 */
export interface RouteSpec {
  method: HttpMethod;
  path: string;
  /** Public routes need no session. Everything else returns 401 without one. */
  public: boolean;
  /** Response body type; json unless stated. */
  body: 'json' | 'csv' | 'binary';
}

export const API_ROUTES = {
  health: { method: 'GET', path: '/api/health', public: true, body: 'json' },

  login: { method: 'POST', path: '/api/auth/login', public: true, body: 'json' },
  logout: { method: 'POST', path: '/api/auth/logout', public: false, body: 'json' },
  session: { method: 'GET', path: '/api/auth/session', public: false, body: 'json' },
  loginCode: { method: 'POST', path: '/api/auth/login/code', public: true, body: 'json' },
  setup: { method: 'POST', path: '/api/auth/setup', public: true, body: 'json' },
  twoFactor: { method: 'GET', path: '/api/auth/two-factor', public: false, body: 'json' },
  startTwoFactor: { method: 'POST', path: '/api/auth/two-factor/start', public: false, body: 'json' },
  confirmTwoFactor: { method: 'POST', path: '/api/auth/two-factor/confirm', public: false, body: 'json' },
  disableTwoFactor: { method: 'POST', path: '/api/auth/two-factor/disable', public: false, body: 'json' },

  passkeyLoginStart: { method: 'POST', path: '/api/auth/passkey/start', public: true, body: 'json' },
  passkeyLogin: { method: 'POST', path: '/api/auth/passkey', public: true, body: 'json' },
  security: { method: 'GET', path: '/api/auth/security', public: false, body: 'json' },
  setLock: { method: 'PUT', path: '/api/auth/lock', public: false, body: 'json' },
  startPasskey: { method: 'POST', path: '/api/auth/passkeys/start', public: false, body: 'json' },
  addPasskey: { method: 'POST', path: '/api/auth/passkeys', public: false, body: 'json' },
  deletePasskey: { method: 'DELETE', path: '/api/auth/passkeys', public: false, body: 'json' },

  overview: { method: 'GET', path: '/api/overview', public: false, body: 'json' },
  assets: { method: 'GET', path: '/api/assets', public: false, body: 'json' },
  assetDetail: { method: 'GET', path: '/api/assets/:assetId', public: false, body: 'json' },
  accountDetail: { method: 'GET', path: '/api/accounts/:accountId/:assetId', public: false, body: 'json' },

  transactions: { method: 'GET', path: '/api/transactions', public: false, body: 'json' },
  operations: { method: 'GET', path: '/api/operations', public: false, body: 'json' },
  investments: { method: 'GET', path: '/api/investments', public: false, body: 'json' },
  money: { method: 'GET', path: '/api/money', public: false, body: 'json' },
  categories: { method: 'GET', path: '/api/categories', public: false, body: 'json' },
  addCategory: { method: 'POST', path: '/api/categories', public: false, body: 'json' },
  renameCategory: { method: 'PUT', path: '/api/categories/:categoryId', public: false, body: 'json' },
  deleteCategory: { method: 'DELETE', path: '/api/categories/:categoryId', public: false, body: 'json' },
  /** The category of a booking, for every booking of the same shop. */
  setCategory: { method: 'PUT', path: '/api/entries/:entryId/category', public: false, body: 'json' },
  transactionsCsv: { method: 'GET', path: '/api/transactions/export.csv', public: false, body: 'csv' },
  setOverride: { method: 'PUT', path: '/api/entries/:entryId/override', public: false, body: 'json' },
  setNote: { method: 'PUT', path: '/api/entries/:entryId/note', public: false, body: 'json' },
  deleteOverride: { method: 'DELETE', path: '/api/entries/:entryId/override', public: false, body: 'json' },
  transferReview: { method: 'GET', path: '/api/transfers/review', public: false, body: 'json' },
  setTransferLink: { method: 'PUT', path: '/api/transfers/links', public: false, body: 'json' },
  setTransferGroup: { method: 'PUT', path: '/api/transfers/groups', public: false, body: 'json' },
  deleteTransferLink: {
    method: 'DELETE',
    path: '/api/transfers/links/:outEntryId/:inEntryId',
    public: false,
    body: 'json',
  },
  manualOptions: { method: 'GET', path: '/api/manual/options', public: false, body: 'json' },
  manualEntry: { method: 'GET', path: '/api/manual/:id', public: false, body: 'json' },
  createManualEntry: { method: 'POST', path: '/api/manual', public: false, body: 'json' },
  updateManualEntry: { method: 'PUT', path: '/api/manual/:id', public: false, body: 'json' },
  /** Deletes a manual entry, or an imported one (`:id` is then its entry id). */
  deleteManualEntry: { method: 'DELETE', path: '/api/manual/:id', public: false, body: 'json' },

  /** The demo, to look at before the first source: sets a cookie, the page has to load anew. */
  startDemo: { method: 'POST', path: '/api/demo', public: false, body: 'json' },
  leaveDemo: { method: 'POST', path: '/api/demo/leave', public: false, body: 'json' },
  connectors: { method: 'GET', path: '/api/connectors', public: false, body: 'json' },
  sources: { method: 'GET', path: '/api/sources', public: false, body: 'json' },
  createSource: { method: 'POST', path: '/api/sources', public: false, body: 'json' },
  updateSource: { method: 'PUT', path: '/api/sources/:sourceId', public: false, body: 'json' },
  renameAccount: { method: 'PUT', path: '/api/accounts/:accountId', public: false, body: 'json' },
  deleteSource: { method: 'DELETE', path: '/api/sources/:sourceId', public: false, body: 'json' },
  testSource: { method: 'POST', path: '/api/sources/:sourceId/test', public: false, body: 'json' },
  syncSource: { method: 'POST', path: '/api/sources/:sourceId/sync', public: false, body: 'json' },
  assignMails: { method: 'PUT', path: '/api/sources/:sourceId/mail-account', public: false, body: 'json' },
  importSource: { method: 'POST', path: '/api/sources/:sourceId/import', public: false, body: 'json' },
  importFile: { method: 'POST', path: '/api/files', public: false, body: 'json' },
  publicKey: { method: 'GET', path: '/api/connectors/:kind/key', public: false, body: 'json' },
  recognizeWallet: { method: 'POST', path: '/api/connectors/:kind/recognize', public: false, body: 'json' },
  /** The address the bank sent the browser to, pasted by the user: without https the bank cannot reach WealthView. */
  finishConsent: { method: 'POST', path: '/api/bank/return', public: false, body: 'json' },
  startConsent: { method: 'POST', path: '/api/sources/:sourceId/consent', public: false, body: 'json' },
  /** The bank sends the browser here, without the session (another site): the random `state` protects it. */
  bankCallback: { method: 'GET', path: '/api/bank/callback', public: true, body: 'json' },
  /** Has its own key (WV_FEED_KEY_FILE) instead of a session. */
  accountFeed: { method: 'GET', path: '/api/feed/account', public: true, body: 'json' },
  /** Has its own key too (WV_PLAN_FEED_KEY_FILE). */
  planFeed: { method: 'GET', path: '/api/feed/plan', public: true, body: 'json' },
  syncAll: { method: 'POST', path: '/api/sync', public: false, body: 'json' },

  reconciliation: { method: 'GET', path: '/api/reconciliation', public: false, body: 'json' },
  settings: { method: 'GET', path: '/api/settings', public: false, body: 'json' },
  updateSettings: { method: 'PUT', path: '/api/settings', public: false, body: 'json' },
  setMasterKeyCopied: { method: 'PUT', path: '/api/settings/master-key', public: false, body: 'json' },
  setUpdates: { method: 'PUT', path: '/api/settings/updates', public: false, body: 'json' },
  updateAi: { method: 'PUT', path: '/api/settings/ai', public: false, body: 'json' },
  testAi: { method: 'POST', path: '/api/settings/ai/test', public: false, body: 'json' },
  removeAi: { method: 'DELETE', path: '/api/settings/ai', public: false, body: 'json' },
  setYahoo: { method: 'PUT', path: '/api/settings/yahoo', public: false, body: 'json' },
  updateCoingecko: { method: 'PUT', path: '/api/settings/coingecko', public: false, body: 'json' },
  removeCoingecko: { method: 'DELETE', path: '/api/settings/coingecko', public: false, body: 'json' },
  updateAssetSettings: { method: 'PUT', path: '/api/settings/assets/:assetId', public: false, body: 'json' },
  updateSourceSettings: { method: 'PUT', path: '/api/settings/sources/:sourceId', public: false, body: 'json' },

  logos: { method: 'GET', path: '/api/logos', public: false, body: 'json' },
  logo: { method: 'GET', path: '/api/logos/:file', public: false, body: 'binary' },
  ownLogo: { method: 'GET', path: '/api/logos/own/:file', public: false, body: 'binary' },
  pickedLogo: { method: 'GET', path: '/api/logos/picked/:target', public: false, body: 'binary' },
  pickLogo: { method: 'POST', path: '/api/logos/picked', public: false, body: 'json' },
  dropLogo: { method: 'DELETE', path: '/api/logos/picked/:target', public: false, body: 'json' },

  androidManifest: { method: 'GET', path: '/api/app/android/manifest', public: false, body: 'json' },
  androidApk: { method: 'GET', path: '/api/app/android/apk/:versionCode', public: false, body: 'binary' },

  taxStatus: { method: 'GET', path: '/api/tax/:year', public: false, body: 'json' },
  fetchKursliste: { method: 'POST', path: '/api/tax/:year/kursliste/fetch', public: false, body: 'json' },
  /** Takes the zip file itself (content-type application/zip), not JSON. */
  uploadKursliste: { method: 'POST', path: '/api/tax/:year/kursliste', public: false, body: 'json' },
  updateTaxPerson: { method: 'PUT', path: '/api/tax/person', public: false, body: 'json' },
  taxPdf: { method: 'GET', path: '/api/tax/:year/report.pdf', public: false, body: 'binary' },
  taxCsv: { method: 'GET', path: '/api/tax/:year/transactions.csv', public: false, body: 'csv' },
  taxDocuments: { method: 'GET', path: '/api/tax/:year/documents', public: false, body: 'json' },
  addTaxDocument: { method: 'POST', path: '/api/tax/:year/documents', public: false, body: 'json' },
  updateTaxDocument: { method: 'PUT', path: '/api/tax/documents/:documentId', public: false, body: 'json' },
  deleteTaxDocument: { method: 'DELETE', path: '/api/tax/documents/:documentId', public: false, body: 'json' },
  taxDocumentFile: { method: 'GET', path: '/api/tax/documents/:documentId/file', public: false, body: 'binary' },
  taxZip: { method: 'GET', path: '/api/tax/:year/all.zip', public: false, body: 'binary' },

  plan: { method: 'GET', path: '/api/plan', public: false, body: 'json' },
  updatePlanSettings: { method: 'PUT', path: '/api/plan/settings', public: false, body: 'json' },
  addPlanCosts: { method: 'POST', path: '/api/plan/costs', public: false, body: 'json' },
  updatePlanCost: { method: 'PUT', path: '/api/plan/costs/:costId', public: false, body: 'json' },
  /** One from the bookings is not suggested again; deleting a cancelled one undoes that. */
  deletePlanCost: { method: 'DELETE', path: '/api/plan/costs/:costId', public: false, body: 'json' },
  addPlanGoal: { method: 'POST', path: '/api/plan/goals', public: false, body: 'json' },
  updatePlanGoal: { method: 'PUT', path: '/api/plan/goals/:goalId', public: false, body: 'json' },
  /** What is in the pot goes to the main goal; the main goal can go only as the last one. */
  deletePlanGoal: { method: 'DELETE', path: '/api/plan/goals/:goalId', public: false, body: 'json' },
  addPlanTaxes: { method: 'POST', path: '/api/plan/taxes', public: false, body: 'json' },
  deletePlanTaxes: { method: 'DELETE', path: '/api/plan/taxes/:taxId', public: false, body: 'json' },
  planAnswer: { method: 'PUT', path: '/api/plan/answers/:entryId', public: false, body: 'json' },
  planMessages: { method: 'GET', path: '/api/plan/messages', public: false, body: 'json' },
  unknownShops: { method: 'GET', path: '/api/plan/shops', public: false, body: 'json' },
  /** What a shop is, by one of its bookings; it counts for all of them. */
  answerShop: { method: 'PUT', path: '/api/plan/shops/:entryId', public: false, body: 'json' },

  boot: { method: 'GET', path: '/api/boot', public: false, body: 'json' },

  views: { method: 'GET', path: '/api/views', public: false, body: 'json' },
  saveView: { method: 'POST', path: '/api/views', public: false, body: 'json' },
  renameView: { method: 'PUT', path: '/api/views/:viewId', public: false, body: 'json' },
  deleteView: { method: 'DELETE', path: '/api/views/:viewId', public: false, body: 'json' },
} as const satisfies Record<string, RouteSpec>;

export type RouteName = keyof typeof API_ROUTES;

type NoParams = Record<string, never>;
/** Body of non-GET routes that take no data: the client sends `{}` (see RouteSpec). */
type EmptyBody = Record<string, never>;
interface Endpoint<Params, Query, Body, Response> {
  params: Params;
  query: Query;
  body: Body;
  response: Response;
}

/** Types of every route. Body `undefined` = GET (no request body), `EmptyBody` = `{}`. Response `string` = CSV, `Blob` = binary file. */
export interface ApiTypes {
  health: Endpoint<NoParams, NoParams, undefined, HealthResponse>;
  login: Endpoint<NoParams, NoParams, LoginRequest, LoginResponse>;
  logout: Endpoint<NoParams, NoParams, EmptyBody, OkResponse>;
  session: Endpoint<NoParams, NoParams, undefined, SessionResponse>;
  loginCode: Endpoint<NoParams, NoParams, LoginCodeRequest, OkResponse>;
  setup: Endpoint<NoParams, NoParams, SetupRequest, OkResponse>;
  twoFactor: Endpoint<NoParams, NoParams, undefined, TwoFactorStatusResponse>;
  startTwoFactor: Endpoint<NoParams, NoParams, EmptyBody, TwoFactorStartResponse>;
  confirmTwoFactor: Endpoint<NoParams, NoParams, TwoFactorConfirmRequest, TwoFactorConfirmResponse>;
  disableTwoFactor: Endpoint<NoParams, NoParams, TwoFactorDisableRequest, OkResponse>;
  passkeyLoginStart: Endpoint<NoParams, NoParams, EmptyBody, PasskeyLoginStartResponse>;
  passkeyLogin: Endpoint<NoParams, NoParams, PasskeyLoginRequest, OkResponse>;
  security: Endpoint<NoParams, NoParams, undefined, SecurityResponse>;
  setLock: Endpoint<NoParams, NoParams, LockRequest, OkResponse>;
  startPasskey: Endpoint<NoParams, NoParams, LoginRequest, PasskeyStartResponse>;
  addPasskey: Endpoint<NoParams, NoParams, AddPasskeyRequest, OkResponse>;
  /** The id in the body: some devices make ones too long for an address. */
  deletePasskey: Endpoint<NoParams, NoParams, { id: string }, OkResponse>;
  overview: Endpoint<NoParams, RangeQuery, undefined, OverviewResponse>;
  assets: Endpoint<NoParams, RangeQuery, undefined, AssetsResponse>;
  assetDetail: Endpoint<{ assetId: string }, RangeQuery, undefined, AssetDetailResponse>;
  accountDetail: Endpoint<{ accountId: string; assetId: string }, RangeQuery, undefined, AccountDetailResponse>;
  transactions: Endpoint<NoParams, TransactionsQuery, undefined, TransactionsResponse>;
  operations: Endpoint<NoParams, TransactionsQuery, undefined, OperationsResponse>;
  investments: Endpoint<NoParams, RangeQuery, undefined, InvestmentsResponse>;
  money: Endpoint<NoParams, RangeQuery, undefined, MoneyResponse>;
  categories: Endpoint<NoParams, NoParams, undefined, SpendingCategoriesResponse>;
  addCategory: Endpoint<NoParams, NoParams, { name: string }, SpendingCategoriesResponse & { id: string }>;
  renameCategory: Endpoint<{ categoryId: string }, NoParams, { name: string }, SpendingCategoriesResponse>;
  deleteCategory: Endpoint<{ categoryId: string }, NoParams, EmptyBody, SpendingCategoriesResponse>;
  setCategory: Endpoint<{ entryId: string }, NoParams, { category: string | null }, OkResponse>;
  transactionsCsv: Endpoint<NoParams, TransactionsQuery, undefined, string>;
  setOverride: Endpoint<{ entryId: string }, NoParams, SetOverrideRequest, OverrideResponse>;
  /** Of the whole operation the entry belongs to; an empty one deletes it. */
  setNote: Endpoint<{ entryId: string }, NoParams, { note: string; previous?: string }, OkResponse>;
  deleteOverride: Endpoint<{ entryId: string }, NoParams, EmptyBody, OkResponse>;
  transferReview: Endpoint<NoParams, CurrencyQuery, undefined, TransferReviewResponse>;
  setTransferLink: Endpoint<NoParams, NoParams, SetTransferLinkRequest, OkResponse>;
  setTransferGroup: Endpoint<NoParams, NoParams, SetTransferGroupRequest, OkResponse>;
  deleteTransferLink: Endpoint<{ outEntryId: string; inEntryId: string }, NoParams, EmptyBody, OkResponse>;
  manualOptions: Endpoint<NoParams, NoParams, undefined, ManualOptionsResponse>;
  manualEntry: Endpoint<{ id: string }, NoParams, undefined, ManualEntryResponse>;
  createManualEntry: Endpoint<NoParams, NoParams, ManualEntryRequest, ManualEntryResponse>;
  updateManualEntry: Endpoint<{ id: string }, NoParams, ManualEntryRequest, ManualEntryResponse>;
  deleteManualEntry: Endpoint<{ id: string }, NoParams, EmptyBody, OkResponse>;
  startDemo: Endpoint<NoParams, NoParams, EmptyBody, OkResponse>;
  leaveDemo: Endpoint<NoParams, NoParams, EmptyBody, OkResponse>;
  connectors: Endpoint<NoParams, NoParams, undefined, ConnectorsResponse>;
  sources: Endpoint<NoParams, NoParams, undefined, SourcesResponse>;
  createSource: Endpoint<NoParams, NoParams, CreateSourceRequest, SourceResponse>;
  updateSource: Endpoint<{ sourceId: string }, NoParams, UpdateSourceRequest, SourceResponse>;
  /** `label`: empty for the name its source gives it. */
  renameAccount: Endpoint<{ accountId: string }, NoParams, { label: string }, SourceResponse>;
  deleteSource: Endpoint<{ sourceId: string }, NoParams, EmptyBody, OkResponse>;
  testSource: Endpoint<{ sourceId: string }, NoParams, EmptyBody, TestSourceResponse>;
  syncSource: Endpoint<{ sourceId: string }, NoParams, EmptyBody, SyncStartedResponse>;
  /** Which account the mails about `key` (MailboxStatus.waiting) are of. */
  assignMails: Endpoint<{ sourceId: string }, NoParams, { key: string; iban: string }, SourceResponse>;
  importSource: Endpoint<{ sourceId: string }, NoParams, ImportSourceRequest, ImportSourceResponse>;
  importFile: Endpoint<NoParams, NoParams, ImportSourceRequest, ImportFileResponse>;
  publicKey: Endpoint<{ kind: string }, NoParams, undefined, PublicKeyResponse>;
  recognizeWallet: Endpoint<{ kind: string }, NoParams, { text: string }, RecognizeWalletResponse>;
  finishConsent: Endpoint<NoParams, NoParams, { address: string }, OkResponse>;
  startConsent: Endpoint<{ sourceId: string }, NoParams, EmptyBody, ConsentResponse>;
  bankCallback: Endpoint<NoParams, { state?: string; code?: string; error?: string }, undefined, never>;
  accountFeed: Endpoint<NoParams, { from?: string }, undefined, AccountFeedResponse>;
  planFeed: Endpoint<NoParams, NoParams, undefined, PlanFeedResponse>;
  syncAll: Endpoint<NoParams, NoParams, EmptyBody, SyncAllResponse>;
  reconciliation: Endpoint<NoParams, NoParams, undefined, ReconciliationResponse>;
  settings: Endpoint<NoParams, NoParams, undefined, SettingsResponse>;
  updateSettings: Endpoint<NoParams, NoParams, UpdateSettingsRequest, SettingsResponse>;
  setMasterKeyCopied: Endpoint<NoParams, NoParams, undefined, OkResponse>;
  setUpdates: Endpoint<NoParams, NoParams, Partial<VersionCheckRequest>, VersionCheck>;
  updateAi: Endpoint<NoParams, NoParams, UpdateAiRequest, AiSettings>;
  testAi: Endpoint<NoParams, NoParams, EmptyBody, AiSettings>;
  removeAi: Endpoint<NoParams, NoParams, EmptyBody, AiSettings>;
  setYahoo: Endpoint<NoParams, NoParams, YahooSettings, YahooSettings>;
  updateCoingecko: Endpoint<NoParams, NoParams, UpdateCoingeckoRequest, CoingeckoSettings>;
  removeCoingecko: Endpoint<NoParams, NoParams, EmptyBody, CoingeckoSettings>;
  updateAssetSettings: Endpoint<{ assetId: string }, NoParams, UpdateAssetSettingsRequest, AssetSettingRow>;
  updateSourceSettings: Endpoint<{ sourceId: string }, NoParams, UpdateSourceSettingsRequest, SettingsResponse>;
  logos: Endpoint<NoParams, NoParams, undefined, LogosResponse>;
  logo: Endpoint<{ file: string }, NoParams, undefined, Blob>;
  ownLogo: Endpoint<{ file: string }, NoParams, undefined, Blob>;
  pickedLogo: Endpoint<{ target: string }, { v?: string; size?: string }, undefined, Blob>;
  pickLogo: Endpoint<NoParams, NoParams, PickLogoRequest, LogosResponse>;
  dropLogo: Endpoint<{ target: string }, NoParams, EmptyBody, LogosResponse>;
  androidManifest: Endpoint<NoParams, NoParams, undefined, AndroidManifestResponse>;
  androidApk: Endpoint<{ versionCode: string }, NoParams, undefined, Blob>;
  taxStatus: Endpoint<{ year: string }, NoParams, undefined, TaxStatusResponse>;
  fetchKursliste: Endpoint<{ year: string }, NoParams, EmptyBody, TaxStatusResponse>;
  uploadKursliste: Endpoint<{ year: string }, NoParams, Blob, TaxStatusResponse>;
  updateTaxPerson: Endpoint<NoParams, NoParams, TaxPerson, TaxPerson>;
  taxPdf: Endpoint<{ year: string }, NoParams, undefined, Blob>;
  taxCsv: Endpoint<{ year: string }, NoParams, undefined, string>;
  taxDocuments: Endpoint<{ year: string }, NoParams, undefined, TaxDocumentsResponse>;
  addTaxDocument: Endpoint<{ year: string }, NoParams, AddTaxDocumentRequest, TaxDocumentsResponse>;
  /** Changing and deleting answer with the papers of the year it was in. */
  updateTaxDocument: Endpoint<{ documentId: string }, NoParams, UpdateTaxDocumentRequest, TaxDocumentsResponse>;
  deleteTaxDocument: Endpoint<{ documentId: string }, NoParams, EmptyBody, TaxDocumentsResponse>;
  /** To look at in the browser; `download`: to keep. */
  taxDocumentFile: Endpoint<{ documentId: string }, { download?: '1' }, undefined, Blob>;
  taxZip: Endpoint<{ year: string }, NoParams, undefined, Blob>;
  /** Whatever changes the plan answers with the whole new one. */
  plan: Endpoint<NoParams, NoParams, undefined, PlanResponse>;
  updatePlanSettings: Endpoint<NoParams, NoParams, PlanSettingsInput, PlanResponse>;
  addPlanCosts: Endpoint<NoParams, NoParams, { costs: PlanCostInput[] }, PlanResponse & { added: string[] }>;
  updatePlanCost: Endpoint<{ costId: string }, NoParams, PlanCostInput, PlanResponse>;
  deletePlanCost: Endpoint<{ costId: string }, NoParams, EmptyBody, PlanResponse>;
  addPlanGoal: Endpoint<NoParams, NoParams, PlanGoalInput, PlanResponse>;
  updatePlanGoal: Endpoint<{ goalId: string }, NoParams, PlanGoalInput, PlanResponse>;
  deletePlanGoal: Endpoint<{ goalId: string }, NoParams, EmptyBody, PlanResponse>;
  /** `day`: default today. */
  addPlanTaxes: Endpoint<NoParams, NoParams, { amount: number; day?: string }, PlanResponse>;
  deletePlanTaxes: Endpoint<{ taxId: string }, NoParams, EmptyBody, PlanResponse>;
  /** Null: not answered. */
  planAnswer: Endpoint<{ entryId: string }, NoParams, { to: PlanAnswer | null }, PlanResponse>;
  /** `back`: how many finished months before the last one. */
  planMessages: Endpoint<NoParams, { after?: string }, undefined, PlanMessagesResponse>;
  unknownShops: Endpoint<NoParams, NoParams, undefined, UnknownShopsResponse>;
  answerShop: Endpoint<{ entryId: string }, NoParams, ShopAnswerRequest, ShopAnswerResponse>;
  boot: Endpoint<NoParams, NoParams, undefined, BootResponse>;
  views: Endpoint<NoParams, NoParams, undefined, ViewsResponse>;
  saveView: Endpoint<NoParams, NoParams, SaveViewRequest, ViewsResponse>;
  renameView: Endpoint<{ viewId: string }, NoParams, RenameViewRequest, ViewsResponse>;
  deleteView: Endpoint<{ viewId: string }, NoParams, EmptyBody, ViewsResponse>;
}

/** Fills `:name` placeholders of a route path. */
export function buildPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z]+)/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing path parameter "${name}" for ${path}`);
    return encodeURIComponent(value);
  });
}

/** Builds a query string from defined values ("" when empty). */
export function buildQuery(query: object = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}
