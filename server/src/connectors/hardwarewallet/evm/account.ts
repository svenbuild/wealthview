// EVM accounts (DESIGN.md 3.3): one normalizer for Etherscan-style rows, paging by block that never cuts a block,
// only final blocks (chain.minConfirmations).
import type { RawAsset, RawBalance, RawEntry, SyncContext } from '@wealthview/shared';
import { formatUnits, isoFromSeconds } from '../amounts';
import { finalHeight, type Chunk } from '../chunk';
import type { Sleep, WalletAccount } from '../chain';
import { legEntries, type Leg } from '../legs';
import { knownToken, rereadBlocks, type EvmChain } from './chains';
import { createExplorer, type Explorer, type ExplorerRow, type ListAction } from './explorer';

const LIST_ACTIONS: ListAction[] = ['txlist', 'txlistinternal', 'tokentx'];

/** Account external id: evm:<chainId>:<address>. */
export interface EvmAccount extends WalletAccount {
  /** Lowercase. */
  address: string;
  chain: EvmChain;
}

interface EvmRows {
  txs: ExplorerRow[];
  internals: ExplorerRow[];
  tokens: ExplorerRow[];
}

interface TxGroup {
  hash: string;
  time: string;
  legs: Leg[];
}

/** What a tokentx row of the chain's wrapped native coin says about it. */
function wrappedRow(chain: EvmChain): ExplorerRow {
  const { contract, symbol, name } = chain.wrapped;
  return { contractAddress: contract, tokenSymbol: symbol, tokenName: name, tokenDecimal: '18' } as ExplorerRow;
}

/**
 * Asset metadata of a tokentx row. Known tokens use their fixed metadata. Others: hidden when rated unsafe by the
 * explorer (statusRep 2) or without valid decimals (ERC-20 decimals are optional, default 0, at most 255), so a
 * broken airdrop never stops the sync.
 */
export function tokenAsset(chain: EvmChain, row: ExplorerRow): RawAsset {
  const contract = (row.contractAddress ?? '').toLowerCase();
  const known = knownToken(chain.id, contract);
  // Never hidden: the id is shared with other sources (e.g. USDC on Kraken), and the list holds only real contracts.
  if (known) return { id: known.id, symbol: known.id, name: known.name, kind: 'crypto', decimals: known.decimals, hidden: false };
  const id = `EVM:${chain.id}:${contract}`;
  return {
    id,
    symbol: row.tokenSymbol?.slice(0, MAX_TEXT) || 'TOKEN',
    name: (row.tokenName || row.tokenSymbol)?.slice(0, MAX_TEXT) || id,
    kind: 'crypto',
    decimals: hasDecimals(row) ? Number(row.tokenDecimal) : 0,
    hidden: unreadable(row) || looksLikeSpam(chain, contract, row.tokenSymbol ?? '', row.tokenName ?? ''),
  };
}

/** Whoever makes a token writes its name and symbol, as long as they like. */
const MAX_TEXT = 80;
const hasDecimals = (row: ExplorerRow) => /^\d+$/.test(row.tokenDecimal ?? '') && Number(row.tokenDecimal) <= 255;

/** Rated unsafe by the explorer, or without valid decimals: hidden, and its balance is never asked. */
function unreadable(row: ExplorerRow): boolean {
  return row.statusRep === '2' || !hasDecimals(row);
}

/** Advertising in a token's name or symbol: a web address or a call to claim something. */
const ADVERT = /https?:|www\.|\.(com|io|xyz|org|net|app|ink|live|site|online|top|vip|cc)\b|claim|visit|airdrop/i;

/**
 * Scam tokens sent unasked: a symbol with look-alike letters from other scripts or
 * spaces ("РOL" with a Cyrillic Р), advertising, or the symbol of the chain's coin, its wrapped coin or a known
 * stablecoin on another contract (a second "WPOL"). Their Transfer events are often fake, so balance and entries differ.
 */
function looksLikeSpam(chain: EvmChain, contract: string, symbol: string, name: string): boolean {
  if (!/^[\x21-\x7e]*$/.test(symbol)) return true;
  if (ADVERT.test(symbol) || ADVERT.test(name)) return true;
  const copied = [chain.native.symbol, chain.wrapped.symbol, 'USDC', 'USDT', 'DAI'].map((item) => item.toUpperCase());
  return copied.includes(symbol.toUpperCase()) && contract !== chain.wrapped.contract;
}

/** Compares an address field (may be empty or null, e.g. `to` of a contract creation) with a lowercase address. */
function isAddress(field: string | null | undefined, address: string): boolean {
  return (field ?? '').toLowerCase() === address;
}

/** Signed amount of a row for the account: received minus sent (zero for a self-send). */
function signed(row: ExplorerRow, address: string): bigint {
  const value = BigInt(row.value || '0');
  return (isAddress(row.to, address) ? value : 0n) - (isAddress(row.from, address) ? value : 0n);
}

/**
 * Converts the rows of one block range into entries. All legs of a tx share the group evm:<chainId>:<hash>.
 * `l1Fees` holds the L1 data fee of OP-stack txs the account sent.
 */
export function evmEntries(chain: EvmChain, account: EvmAccount, rows: EvmRows, l1Fees: Map<string, bigint>): { entries: RawEntry[]; assets: RawAsset[] } {
  const groups = new Map<string, TxGroup>();
  const assets = new Map<string, RawAsset>();
  const legsOf = (row: ExplorerRow): Leg[] => {
    const hash = row.hash.toLowerCase();
    let group = groups.get(hash);
    if (!group) {
      group = { hash, time: isoFromSeconds(row.timeStamp), legs: [] };
      groups.set(hash, group);
    }
    return group.legs;
  };
  const native = chain.native;
  const addNative = (row: ExplorerRow, externalId: string, amount: bigint, fee: boolean) => {
    if (amount === 0n) return;
    assets.set(native.id, native);
    legsOf(row).push({ externalId, asset: native.id, amount, decimals: native.decimals, fee, raw: row });
  };

  // A reverted tx undoes every call inside it: its internal calls and token transfers move nothing either.
  const failed = new Set(rows.txs.filter((row) => row.isError === '1').map((row) => row.hash.toLowerCase()));
  for (const row of rows.txs) {
    const hash = row.hash.toLowerCase();
    legsOf(row);
    // A failed tx moves no value; only its gas is booked.
    if (row.isError !== '1') addNative(row, hash, signed(row, account.address), false);
    if (isAddress(row.from, account.address)) {
      const gas = BigInt(row.gasUsed || '0') * BigInt(row.gasPrice || '0') + (l1Fees.get(hash) ?? 0n);
      addNative(row, `${hash}:fee`, -gas, true);
    }
  }
  for (const row of rows.internals) {
    if (row.isError === '1' || failed.has(row.hash.toLowerCase())) continue;
    addNative(row, `${row.hash.toLowerCase()}:${row.traceId ?? ''}`, signed(row, account.address), false);
  }
  // tokentx has no log index: identical rows are told apart by a counter, so the API's row order does not matter.
  const seen = new Map<string, number>();
  for (const row of rows.tokens) {
    const amount = signed(row, account.address);
    if (amount === 0n || failed.has(row.hash.toLowerCase())) continue;
    const asset = tokenAsset(chain, row);
    assets.set(asset.id, asset);
    const key = [row.hash, row.contractAddress, row.from, row.to, row.value].map((part) => String(part).toLowerCase()).join(':');
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    legsOf(row).push({ externalId: `${key}:${n}`, asset: asset.id, amount, decimals: asset.decimals, fee: false, raw: row });
  }

  // Wrapping: the native coin sent to the wrapped-native contract mints the wrapped token to the sender; unwrapping
  // (withdraw) burns it and the contract sends the coin back (an internal row from the contract). Neither emits a
  // Transfer, so tokentx may have no row: the token leg is added here, unless the explorer lists one.
  const wrapped = chain.wrapped.contract;
  const tokenListed = (hash: string) => rows.tokens.some((row) => row.hash.toLowerCase() === hash && isAddress(row.contractAddress, wrapped));
  const addWrapped = (row: ExplorerRow, externalId: string, amount: bigint) => {
    const asset = tokenAsset(chain, wrappedRow(chain));
    assets.set(asset.id, asset);
    legsOf(row).push({ externalId, asset: asset.id, amount, decimals: asset.decimals, fee: false, raw: row });
  };
  for (const row of rows.txs) {
    const hash = row.hash.toLowerCase();
    const value = BigInt(row.value || '0');
    if (row.isError === '1' || value === 0n || !isAddress(row.from, account.address) || !isAddress(row.to, wrapped) || tokenListed(hash)) continue;
    addWrapped(row, `${hash}:wrap`, value);
  }
  for (const row of rows.internals) {
    const hash = row.hash.toLowerCase();
    const value = BigInt(row.value || '0');
    if (row.isError === '1' || failed.has(hash) || value === 0n || !isAddress(row.from, wrapped) || !isAddress(row.to, account.address) || tokenListed(hash)) continue;
    addWrapped(row, `${hash}:${row.traceId ?? ''}:unwrap`, -value);
  }

  const entries = [...groups.values()]
    .sort((a, b) => a.time.localeCompare(b.time) || a.hash.localeCompare(b.hash))
    .flatMap((group) => legEntries({ accountId: account.id, hash: `evm:${chain.id}:${group.hash}`, time: group.time }, group.legs));
  return { entries, assets: [...assets.values()] };
}

/**
 * Rows of one list from `from` to `to`. A full page may end inside a block, so the last block of a full page is
 * dropped (it is fetched again with the next page) and `end` tells how far the rows are complete.
 */
async function listRange(explorer: Explorer, chain: EvmChain, action: ListAction, address: string, from: number, to: number, pageSize: number) {
  const rows = await explorer.list(action, address, from, to, pageSize);
  if (rows.length < pageSize) return { rows, end: to };
  const last = Number(rows.at(-1)!.blockNumber);
  if (Number(rows[0]!.blockNumber) === last) {
    throw new Error(`${chain.name}: block ${last} alone has more than ${pageSize} ${action} rows for ${address}; this account cannot be synced`);
  }
  return { rows: rows.filter((row) => Number(row.blockNumber) < last), end: last - 1 };
}

export function createEvmSync(ctx: SyncContext, pageSize: number, sleep: Sleep) {
  const explorers = new Map<number, Explorer>();
  const explorerOf = (chain: EvmChain): Explorer => {
    let explorer = explorers.get(chain.id);
    if (!explorer) {
      explorer = createExplorer(ctx, chain, sleep);
      explorers.set(chain.id, explorer);
    }
    return explorer;
  };

  /**
   * Final entries above block `after`, plus the last day below it again: rows an explorer indexed late. A resumed
   * scan starts at `resumeFrom` instead. The three lists are fetched for the same range and merged per page. The
   * height never goes below `after`; `scanned` tells how far the re-read got.
   */
  async function* chunks(account: EvmAccount, after: number, resumeFrom?: number): AsyncIterable<Chunk> {
    const { chain, address } = account;
    const explorer = explorerOf(chain);
    const final = finalHeight(await explorer.tipHeight(), chain.minConfirmations);
    for (let from = resumeFrom ?? Math.max(0, after + 1 - rereadBlocks(chain)); from <= final; ) {
      const lists = [];
      for (const action of LIST_ACTIONS) lists.push(await listRange(explorer, chain, action, address, from, final, pageSize));
      const end = Math.min(...lists.map((list) => list.end));
      const [txs, internals, tokens] = lists.map((list) => list.rows.filter((row) => Number(row.blockNumber) <= end)) as [ExplorerRow[], ExplorerRow[], ExplorerRow[]];
      const l1Fees = new Map<string, bigint>();
      if (chain.opStack) {
        for (const row of txs) {
          if (!isAddress(row.from, address)) continue;
          const fee = await explorer.l1Fee(row.hash);
          // Re-read rows need their receipt too (the fee leg is stored again); the warning is only for new blocks.
          if (fee !== null) l1Fees.set(row.hash.toLowerCase(), fee);
          else if (Number(row.blockNumber) > after) ctx.log.warn('OP-stack receipt without l1Fee, only the L2 gas is booked', { chain: chain.name, hash: row.hash });
        }
      }
      yield { ...evmEntries(chain, account, { txs, internals, tokens }, l1Fees), height: Math.max(end, after), scanned: end };
      from = end + 1;
    }
  }

  /**
   * Native and token balances at the latest block. A balance is not aligned with the stored entries when the asset
   * moved above the final block. Those movements are read after the balances, so none that a balance includes is missed.
   */
  async function balances(account: EvmAccount): Promise<RawBalance[]> {
    const { chain, address } = account;
    const explorer = explorerOf(chain);
    const tip = await explorer.tipHeight();
    const final = finalHeight(tip, chain.minConfirmations);
    const time = ctx.now().toISOString();
    // Every token the account ever touched.
    const tokens = new Map<string, ExplorerRow>();
    for (let from = 0; from <= tip; ) {
      const { rows, end } = await listRange(explorer, chain, 'tokentx', address, from, tip, pageSize);
      for (const row of rows) tokens.set((row.contractAddress ?? '').toLowerCase(), row);
      from = end + 1;
    }
    // The wrapped native coin may never appear in tokentx (wrapping emits no Transfer): its balance is read too, and
    // reported when the account holds some.
    const wrapped = chain.wrapped.contract;
    const wrappedUnlisted = !tokens.has(wrapped);
    if (wrappedUnlisted) tokens.set(wrapped, wrappedRow(chain));
    const nativeAmount = await explorer.balance(address);
    // amount null: the balance could not be read (reported not aligned, so reconciliation shows "not available").
    const tokenAmounts: { contract: string; asset: RawAsset; amount: bigint | null }[] = [];
    for (const [contract, row] of tokens) {
      const asset = tokenAsset(chain, row);
      // Rated unsafe or without decimals: no balance calls. Tokens hidden by looksLikeSpam are still read: one stored
      // visible by an earlier version keeps its row, and a balance left out would be stored as 0 (a false drift).
      if (!knownToken(chain.id, contract) && unreadable(row)) continue;
      try {
        const amount = await explorer.tokenBalance(address, contract);
        if (contract !== wrapped || !wrappedUnlisted || amount > 0n) tokenAmounts.push({ contract, asset, amount });
      } catch (error) {
        // An unsolicited token whose balanceOf fails must not block the other balances. It is still reported (not
        // aligned): left out, reconciliation would read it as 0 and show a drift. Known tokens (USDC, ...) never fail
        // like that: their error fails the sync.
        ctx.signal.throwIfAborted();
        if (knownToken(chain.id, contract)) throw error;
        ctx.log.warn('Token balance not available', { chain: chain.name, contract, error: String(error) });
        tokenAmounts.push({ contract, asset, amount: null });
      }
    }
    const movedSinceFinal = (action: ListAction) => explorer.list(action, address, final + 1, null, pageSize);
    const nativeMoved = (await movedSinceFinal('txlist')).length > 0 || (await movedSinceFinal('txlistinternal')).length > 0;
    const recentTokens = await movedSinceFinal('tokentx');
    const tokenMoved = (contract: string) => recentTokens.length >= pageSize || recentTokens.some((row) => isAddress(row.contractAddress, contract));
    return [
      {
        accountExternalId: account.id,
        asset: chain.native.id,
        amount: formatUnits(nativeAmount, chain.native.decimals),
        time,
        aligned: !nativeMoved,
        assetInfo: chain.native,
      },
      ...tokenAmounts.map(({ contract, asset, amount }) => ({
        accountExternalId: account.id,
        asset: asset.id,
        amount: amount === null ? '0' : formatUnits(amount, asset.decimals),
        time,
        // A wrap or unwrap above the final block shows only as a native movement.
        aligned: amount !== null && !tokenMoved(contract) && !(contract === wrapped && nativeMoved),
        assetInfo: asset,
      })),
    ];
  }

  return { chunks, balances };
}
