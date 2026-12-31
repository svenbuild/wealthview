// Connector interface (DESIGN.md 2.3). Nothing outside server/src/connectors/<name>/ knows source details.
import type { AccountType, AssetKind, Entry, RawEntryKind, SourceKind } from './model';

/** The mailbox of a source that reads the mails of a bank. */
export interface MailboxStatus {
  /** Null: none is connected. */
  address: string | null;
  /** Another service of this server puts the bank's mails into a folder (WV_BANK_MAIL_DIR). */
  folder?: boolean;
  /** Swiss time of the last booking a mail told about. */
  lastMail: string | null;
  /** Names of accounts nobody has said yet which one they are. */
  waiting: { key: string; name: string; balance: string; day: string }[];
  /** Bookings are missing between these days. */
  gaps: { iban: string; from: string; to: string }[];
  /** Mails in the bank's name without its signature: not read. */
  refused: number;
  /** Mails of the bank in another language than German. */
  unread: number;
  problem: 'password' | 'server' | null;
}

export interface Connector {
  kind: SourceKind;
  displayName: string;
  /** Drives the "add source" form; secret fields are marked secret: true. */
  configFields: ConfigField[];
  /** Checks credentials with a harmless read call. */
  test(ctx: SyncContext): Promise<TestResult>;
  /** Throws when a config can never work (e.g. an xpub with a bad checksum). No network; run before a source is stored. */
  checkConfig?(config: Record<string, unknown>): void;
  /**
   * Network check before a source is stored, its key replaced or its config changed: throws a plain message when the
   * key may do more than read (what to change at the provider) or a setting does not fit the account.
   */
  checkSettings?(ctx: SyncContext, stored?: Record<string, unknown>): Promise<void>;
  /**
   * What an account stands for outside the app (a wallet key, an address on a chain), as the same
   * text under every source and kind. Two sources must never read the same one, or its data counts twice. Absent for
   * sources whose accounts have no such identity (e.g. Kraken: two sources may well be two accounts).
   */
  accountIdentity?(externalId: string): string;
  /** Shortest sync interval in minutes the source allows (e.g. free data services with a daily quota). Default 1. */
  minSyncIntervalMin?: number;
  listAccounts(ctx: SyncContext): Promise<RawAccount[]>;
  // Capabilities: a connector implements only what its source offers.
  /** Sources that report balances. `start` is the stored state the run's fetchEntries gets next (same object). */
  fetchBalances?(ctx: SyncContext, start?: FetchStart): Promise<RawBalance[]>;
  /** API sources. Windows go oldest first. */
  fetchEntries?(ctx: SyncContext, start: FetchStart): AsyncIterable<EntryPage>;
  /** Its entries come from the bookings of the user's banks (SyncContext.bookingsWith): synced again after new ones. */
  followsBanks?: boolean;
  /** Files of a bank the user picks. Reading the same file again stores nothing twice. */
  importFile?(ctx: SyncContext, file: ImportFile): Promise<ImportResult>;
  /** Whose file it is: the external ids of its accounts (none when it does not name them); null: not a file of this source. */
  fileAccounts?(data: Uint8Array): string[] | null;
  /** The provider wants a public key: the server makes the pair, `field` is the secret its private part is stored as. */
  keyPair?: { field: string; make(): Promise<KeyPair> };
  /** What a pasted public key or address is. Several: only the user knows which. Throws a plain message for anything else. */
  recognizeWallet?(ctx: SyncContext, text: string): Promise<RecognizedWallet[]>;
  /** Funds of the newest file nobody knows the purchases of yet (from its stored secrets). */
  fundsWithoutPlan?(ctx: Pick<SyncContext, 'config' | 'secrets' | 'bookingsWith'>): FundWithoutPlan[];
  /** What is known of the mailbox a source reads, from its stored state. */
  mailbox?(ctx: Pick<SyncContext, 'config' | 'deployment' | 'knownIds'>, checkpoint: unknown): MailboxStatus;
  /** What the user should know of what is stored, in plain sentences for the Sources page. */
  notes?(ctx: Pick<SyncContext, 'config' | 'deployment' | 'knownIds'>): string[];
  /** Sources the user allows on a page of the bank, for a limited time. */
  consent?: ConsentFlow;
}

export interface KeyPair {
  privateKey: string;
  publicKey: string;
}

export interface RecognizedWallet {
  /** "Bitcoin, Native SegWit (bc1q...)" */
  label: string;
  /** Lists to add to those of the source. */
  config: Record<string, unknown>;
  /** Secret fields it cannot be read without. */
  needs: string[];
  /** The same with more networks, which take another key. */
  more?: Omit<RecognizedWallet, 'more'>;
}

export interface FundWithoutPlan {
  isin: string;
  name: string;
  /** Day of the file it is in. */
  day: string;
}

export interface ConsentFlow {
  /** False: this source works from files alone, no access was set up. */
  isSetUp(config: Record<string, unknown>): boolean;
  /** Address of the bank's page. It sends the user back to `redirectUrl` with `state` and a code. */
  start(ctx: SyncContext, redirectUrl: string, state: string): Promise<string>;
  /** Secrets to store with those of the source. */
  finish(ctx: SyncContext, code: string): Promise<Record<string, string>>;
  /** Until when the access is allowed (ISO time); null: not allowed yet. */
  validUntil(secrets: Record<string, string>): string | null;
}

export interface ImportResult extends Pick<EntryPage, 'entries' | 'assets' | 'balances' | 'replacesAll'> {
  accounts: RawAccount[];
  /** The source's config with the accounts the file is of. */
  config?: Record<string, unknown>;
  /** Secrets to store with those of the source. */
  secrets?: Record<string, string>;
}

export type ConfigFieldType = 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'checkbox' | 'list';

export interface ConfigField {
  key: string;
  label: string;
  type: ConfigFieldType;
  /** Secret fields are write-only: encrypted on save, never returned by the API, never prefilled. */
  secret?: boolean;
  /** A secret that is never a private key by design (the key of a data service): the form stops one entered here. */
  noPrivateKey?: boolean;
  required?: boolean;
  /** Optional secrets that belong together, by their name ("Futures key"): they are removed together. */
  removableAs?: string;
  help?: string;
  placeholder?: string;
  /** For select and multiselect. */
  options?: { value: string; label: string }[];
  /** Regular expression source the value must match (text fields). */
  pattern?: string;
  /** For type "list": the fields of one list item (e.g. one xpub with its script type). */
  itemFields?: ConfigField[];
}

export interface TestResult {
  ok: boolean;
  message: string;
  warnings?: string[];
}

export interface FetchStart {
  /** Opaque connector state from the last finished window; null = full backfill. */
  checkpoint: unknown | null;
  /** Window to resume, if a crash interrupted one. */
  window: { from: string; to: string } | null;
  /** Position inside that window. */
  cursor: unknown | null;
}

export interface ImportFile {
  name: string;
  data: Uint8Array;
}

export interface SyncContext {
  /** Non-secret config. */
  config: Record<string, unknown>;
  /** Deployment settings from the environment (not editable in the UI). */
  deployment: {
    /** Self-hosted Esplora/mempool API (WV_ESPLORA_URL); null = the public default. */
    esploraUrl: string | null;
    /** Folder with the bank's booking mails, one file each (WV_BANK_MAIL_DIR); null = none. */
    bankMailDir?: string | null;
    /** A mail server on the own network may be connected (WV_ALLOW_PRIVATE_SERVERS). */
    allowPrivateServers?: boolean;
    /** Tests only: a certificate authority and DNS answers of their own. */
    mailTest?: { timeoutMs?: number; ca?: string; resolveTxt?: (name: string) => Promise<string[][]> };
  };
  /** Decrypted in memory only, never logged. */
  secrets: Record<string, string>;
  /** fetch wrapper: per-host limiter, retry with backoff on 429/5xx. */
  http: RateLimitedHttp;
  now(): Date;
  /** Redacts secrets. */
  log: Logger;
  signal: AbortSignal;
  /** Read-only lookup in `entry`, e.g. to skip detail calls. */
  isKnown(accountExternalId: string, externalId: string): boolean;
  /** Read-only lookup in `entry`: the external ids of an account that start with `prefix`. */
  knownIds(accountExternalId: string, prefix: string): string[];
  /** Read-only lookup in `entry`: what the banks of the user booked to or from sources of this kind (pairHint). */
  bookingsWith(kind: SourceKind): BankBooking[];
}

export interface BankBooking {
  /** Of the entry, and the account and source it belongs to. */
  externalId: string;
  account: string;
  kind: SourceKind;
  time: string;
  asset: string;
  /** Signed, as the bank account sees it. */
  amount: string;
  text: string;
}

export interface RawAccount {
  externalId: string;
  name: string;
  type: Exclude<AccountType, 'transit'>;
  chain: string | null;
  /** False when the source cannot deliver full history (e.g. a Kraken key with query_from). */
  historyComplete: boolean;
  /** The source names no balance for it, so there is nothing to compare its entries with. */
  balanceUnknown?: boolean;
  /** Its balances came with files: a sync names none, and what is stored stays. */
  fromFiles?: boolean;
  /** Of a bank account whose files do not say it: as the user set it. Bookings stored in another one are changed to it. */
  currency?: string;
}

export interface RawBalance {
  accountExternalId: string;
  asset: string;
  /** Decimal string. */
  amount: string;
  /** Reporting time of the balance (ISO UTC). */
  time: string;
  /**
   * False when this balance cannot be compared with the stored entries (e.g. an EVM account with txs newer
   * than the final block). The BTC connector reports its balance already reduced by the net of non-final txs.
   */
  aligned: boolean;
  /** Metadata of the asset if the runner may not know it yet (e.g. a token seen in a balance before any entry). */
  assetInfo?: RawAsset;
}

/**
 * Metadata for an asset seen in a page or a balance (e.g. an ERC-20 token). The runner inserts unknown assets
 * before it stores the entries or snapshots that reference them.
 */
export interface RawAsset {
  id: string;
  symbol: string;
  name: string;
  kind: AssetKind;
  decimals: number;
  /** Suggested hidden flag for new assets (e.g. spam tokens); never overrides a user choice. */
  hidden?: boolean;
  /** Its name says how things are now: a stored one is replaced. */
  changes?: boolean;
}

/** A price only the source knows, in USD per unit; negative for a loss. */
export interface RawPrice {
  asset: string;
  usd: number;
  time: string;
}

export interface EntryPage {
  /** Bounds of the window this page belongs to; windows go oldest first. */
  window: { from: string; to: string };
  /** Final entries only, complete groups only (a group cut at the page end is held back for the next page). */
  entries: RawEntry[];
  /** Saved with the page, so a crash resumes here. */
  cursor: unknown;
  /** Last page of the window (also sent for an empty window). */
  windowDone: boolean;
  /** Required when windowDone: new connector state, stored by the runner. */
  checkpoint?: unknown;
  progress?: { done: number; total?: number; label: string };
  /** Metadata of assets used in `entries` that the runner may not know yet. */
  assets?: RawAsset[];
  /** Prices of assets no price service knows. */
  prices?: RawPrice[];
  /** Balances the same records name (a bank writes the new balance with each booking). */
  balances?: RawBalance[];
  /** The source's config with what was found out on the way (which account a mail is about); stored with the page. */
  config?: Record<string, unknown>;
  /** Entries another way of reading brought in, which these replace. */
  removes?: { accountExternalId: string; externalIds: string[] };
  /** `entries` are all there are: stored ones that are not among them are deleted (not those the user made). */
  replacesAll?: boolean;
}

export interface RawEntry {
  accountExternalId: string;
  /** Unique and stable within the account. */
  externalId: string;
  /** ISO UTC. */
  time: string;
  /** Legs of one trade share it. */
  groupId: string;
  /** Never transfer_in/out; the engine decides that. */
  kind: RawEntryKind;
  /** Asset id (see Asset.id). */
  asset: string;
  /** Signed decimal; principal legs are gross, fees are separate `fee` legs. */
  amount: string;
  /** Chain-qualified. */
  txHash?: string;
  /** Optional exact CHF value of the trade if the source knows it. */
  quoteChf?: number;
  /** Shown with the entry, e.g. how a derived amount came about. */
  note?: string;
  /** The other side of a transfer, as the bank names it (pairHint). */
  pair?: string;
  /** Of an income paid in another asset: the one it comes from (Entry.ofAsset). */
  ofAsset?: string;
  /** Original record for debugging. */
  raw: unknown;
}

export interface Logger {
  debug(message: string, data?: Record<string, unknown>): void;
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

// ---- RateLimitedHttp (implemented in server/src/http/) ----

export interface BucketLimit {
  /** Maximum tokens (burst). */
  capacity: number;
  /** Tokens added per second. */
  refillPerSec: number;
  /** Unit of a numeric Retry-After header from this host. Default "seconds" (Revolut X sends milliseconds). */
  retryAfterUnit?: 'seconds' | 'milliseconds';
}

export interface HttpRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /**
   * Called before every attempt (first try and each retry), after the limiter's wait; its headers and body
   * replace the fixed ones.
   * For signed calls that need a fresh nonce or timestamp per attempt (Kraken, Revolut X). Requests with
   * prepare never follow redirects.
   */
  prepare?: () => PreparedRequest | Promise<PreparedRequest>;
  /** Limiter bucket; default is the URL host. Lets one host have several budgets (e.g. history and detail calls). */
  bucket?: string;
  /** Tokens this call costs; default 1. Redirect hops cost the same again. */
  cost?: number;
  /** Retries for this call; default 5, 0 disables retrying (the caller handles errors itself). */
  maxRetries?: number;
  signal?: AbortSignal;
  /** Per attempt; default 30 s. */
  timeoutMs?: number;
  /** Largest answer, unpacked; default 32 MB. Reading a larger one fails. */
  maxBytes?: number;
  /** Other hosts a redirect may lead to over https (a download that is kept elsewhere). */
  redirectHosts?: string[];
}

/** What `prepare` may set for one attempt. */
export interface PreparedRequest {
  headers?: Record<string, string>;
  body?: string;
}

export interface RateLimitedHttp {
  /**
   * Sets the token bucket of a host or named bucket. Unconfigured buckets get a default of 1 request/s.
   * Calling it again with the same limit keeps the bucket state.
   */
  configure(bucket: string, limit: BucketLimit): void;
  /**
   * Sends a request through the bucket. Retries 429 and 5xx (Retry-After honored, exponential backoff, max 5 retries).
   * A Retry-After pauses the whole bucket; one above 5 minutes is not waited for (the response is returned).
   * Only allowlisted hosts, https only for the public APIs; redirects to another host are refused.
   * Returns the final response, whatever its status.
   */
  request(url: string, init?: HttpRequestInit): Promise<Response>;
  /** Like request, then parses JSON. Throws HttpError when the final status is not 2xx. */
  json<T>(url: string, init?: HttpRequestInit): Promise<T>;
}

/**
 * A temporary refusal of the data provider (rate limit, no answer). The run stops calmly: the stored data stays
 * valid, the Sources page shows a waiting state, and the scheduler does not try again before `retryAt`.
 */
export class RetryLaterError extends Error {
  constructor(
    message: string,
    readonly retryAt: Date,
  ) {
    super(message);
    this.name = 'RetryLaterError';
  }
}

/**
 * Converts a connector entry into a stored entry. The group id is prefixed with the account id so that groups of
 * different accounts never merge (each account's legs form their own group).
 */
export function rawToEntry(raw: RawEntry, accountId: string, id: string): Entry {
  return {
    id,
    accountId,
    externalId: raw.externalId,
    time: raw.time,
    groupId: `${accountId}:${raw.groupId}`,
    kind: raw.kind,
    assetId: raw.asset,
    amount: raw.amount,
    txHash: raw.txHash ?? null,
    quoteChf: raw.quoteChf ?? null,
    note: raw.note ?? null,
    pair: raw.pair ?? null,
    ofAsset: raw.ofAsset ?? null,
  };
}
