// The interface every chain family of the hardware wallet connector implements (README "Adding a chain"). A chain is
// one module: what the form asks for, how a list item becomes accounts, and one sync run that reads balances and final
// entries from public data.
import type { ConfigField, RawBalance, SyncContext } from '@wealthview/shared';
import type { WalletBrand } from './brands';
import type { Chunk } from './chunk';

/** One account of a source: one key or address on one chain. */
export interface WalletAccount {
  /** External id, stable forever (stored with every entry): `<module key>:...`, e.g. btc:p2wpkh:<xpub>, evm:1:<address>. */
  id: string;
  name: string;
}

export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

/** Saved progress a run starts from. */
export interface RunStart {
  /** Per account id: block height (or other ascending position) up to which all entries are stored; -1 none. */
  heights: Record<string, number>;
  /** Per account id: the module's own numbers stored with its last chunk (Bitcoin: tx count per used address). */
  state: Record<string, Record<string, number>>;
}

interface RunOptions {
  /** Rows per explorer call. */
  pageSize: number;
  /** Entries per chunk (whole blocks, so a chunk can be a bit larger). */
  chunkSize: number;
  sleep: Sleep;
}

/**
 * One sync run of a module's accounts. The runner calls `balances` and `chunks` with the same context, so a module can
 * read the chain once per run and share it (Bitcoin does). Hosts and their politeness belong to the module: it
 * configures its own limiter buckets on `ctx.http` and throws RetryLaterError when a host refuses for a while.
 */
export interface ChainRun<A extends WalletAccount> {
  /** Balances of every asset the account holds, native coin and tokens. `aligned: false` when not comparable with the stored entries. */
  balances(account: A): Promise<RawBalance[]>;
  /**
   * Final entries above `after` (the account's stored height), in chunks that never cut a block; the last chunk ends
   * at the height the account is final up to. `resumeFrom` continues an interrupted window after the last block read.
   */
  chunks(account: A, after: number, resumeFrom?: number): AsyncIterable<Chunk>;
}

export interface ChainModule<A extends WalletAccount> {
  /** Key of its accounts in the parsed config, and of its state in the checkpoint (only if it keeps state). */
  key: string;
  /** Key of its list in the source config (the form's list field). */
  configKey: string;
  /** True when its chunks carry `state` that the checkpoint keeps under `key`. */
  keepsState: boolean;
  /** The form's list field: what to paste for this chain, with the brand's words on where to find it. */
  field(brand: WalletBrand): ConfigField;
  /** API key fields its hosts need (secret, write-only); empty for keyless hosts. */
  keyFields(): ConfigField[];
  /** Checks the list items without network and returns their accounts; throws a readable error (never echoing a secret). */
  parse(items: Record<string, unknown>[]): A[];
  /** RawAccount.chain of an account, e.g. "btc", "evm:1". */
  chainOf(account: A): string;
  /**
   * The same text for the same wallet under any source (Connector.accountIdentity), from an account id this module
   * made. Default: the account id itself (e.g. an EVM address is stored in lower case already).
   */
  identity?(accountId: string): string;
  /** One harmless read per host the accounts use, for "Test connection". */
  test(ctx: SyncContext, accounts: A[], sleep: Sleep): Promise<void>;
  createRun(ctx: SyncContext, accounts: A[], start: RunStart, options: RunOptions): ChainRun<A>;
}

/** Trimmed text of a list item field ('' when missing). */
export function text(item: Record<string, unknown>, key: string): string {
  const value = item[key];
  return typeof value === 'string' ? value.trim() : '';
}
