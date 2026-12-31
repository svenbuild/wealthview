// Bitcoin wallets from extended public keys (DESIGN.md 3.3): gap-limit discovery once per run, tx calls only for
// addresses that changed, one net amount per tx and wallet, miner fee as its own leg, only txs with 6 confirmations.
import type { RawAsset, RawBalance, RawEntry, SyncContext } from '@wealthview/shared';
import { perSync } from '../../common';
import { formatUnits, isoFromSeconds } from '../amounts';
import { finalHeight, type Chunk } from '../chunk';
import type { RunStart, Sleep, WalletAccount } from '../chain';
import { legEntries } from '../legs';
import type { ScriptType } from './derive';
import { deriveAddress, parseExtendedKey } from './derive';
import { esploraFor, type AddressInfo, type EsploraTx } from './esplora';

/** Account external id: btc:<scriptType>:<xpub>. */
export interface BtcWallet extends WalletAccount {
  xpub: string;
  scriptType: ScriptType;
}

const BTC_ASSET: RawAsset = { id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 };
const BTC_MIN_CONFIRMATIONS = 6;
/** Unused addresses in a row after which discovery stops, per chain (receive and change). */
const GAP_LIMIT = 20;

/** Sats one wallet paid into and received from a tx, and what every tracked wallet paid in. */
interface TxFlows {
  paid: bigint;
  received: bigint;
  paidBy: Map<string, bigint>;
}

const heightOf = (tx: EsploraTx): number => tx.status.block_height ?? Number.POSITIVE_INFINITY;

function txFlows(tx: EsploraTx, walletId: string, owners: Map<string, string>): TxFlows {
  const paidBy = new Map<string, bigint>();
  for (const input of tx.vin) {
    const owner = input.prevout?.scriptpubkey_address && owners.get(input.prevout.scriptpubkey_address);
    if (owner) paidBy.set(owner, (paidBy.get(owner) ?? 0n) + BigInt(input.prevout!.value));
  }
  let received = 0n;
  for (const output of tx.vout) {
    if (output.scriptpubkey_address && owners.get(output.scriptpubkey_address) === walletId) received += BigInt(output.value);
  }
  return { paid: paidBy.get(walletId) ?? 0n, received, paidBy };
}

/** Splits the fee by input value in whole satoshis; the largest remainders get the leftover sats (ties by id). */
export function splitFee(fee: bigint, paidBy: Map<string, bigint>): Map<string, bigint> {
  const total = [...paidBy.values()].reduce((sum, value) => sum + value, 0n);
  const shares = [...paidBy]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, paid]) => ({ id, share: (fee * paid) / total, rest: (fee * paid) % total }));
  let left = fee - shares.reduce((sum, item) => sum + item.share, 0n);
  for (const item of [...shares].sort((a, b) => (a.rest === b.rest ? a.id.localeCompare(b.id) : a.rest > b.rest ? -1 : 1))) {
    if (left === 0n) break;
    item.share += 1n;
    left -= 1n;
  }
  return new Map(shares.map((item) => [item.id, item.share]));
}

/**
 * Entries of one wallet for one tx. If the wallet paid inputs it carries its share of the miner fee as a `fee` leg;
 * the principal (net + fee share) is a deposit if positive and a withdrawal if negative.
 */
export function txEntries(tx: EsploraTx, walletId: string, owners: Map<string, string>): RawEntry[] {
  const flows = txFlows(tx, walletId, owners);
  const fee = flows.paid > 0n ? splitFee(BigInt(tx.fee), flows.paidBy).get(walletId)! : 0n;
  const principal = flows.received - flows.paid + fee;
  const raw = {
    txid: tx.txid,
    blockHeight: tx.status.block_height,
    fee: tx.fee,
    inputs: tx.vin.map((input) => input.prevout),
    outputs: tx.vout.map((output) => ({ address: output.scriptpubkey_address, value: output.value })),
  };
  return legEntries({ accountId: walletId, hash: `btc:${tx.txid}`, time: isoFromSeconds(tx.status.block_time ?? 0), raw }, [
    { externalId: tx.txid, asset: BTC_ASSET.id, amount: principal, decimals: BTC_ASSET.decimals },
    { externalId: `${tx.txid}:fee`, asset: BTC_ASSET.id, amount: -fee, decimals: BTC_ASSET.decimals, fee: true },
  ]);
}

/**
 * Per used address of a wallet: how many of its confirmed txs have their entries stored. Kept with the wallet's
 * height in the checkpoint (both from the same run), so an address whose tx count is unchanged needs no tx call.
 * An address missing here (new, or a checkpoint of version 1.0.8 or older) has all its txs read once.
 */
type AddressCounts = Record<string, number>;

interface WalletScan {
  /**
   * Height the wallet's entries end at: the final height, or the stored height if that is higher (a fallback host
   * can be a block behind). Blocks up to the stored height were final on an earlier run.
   */
  end: number;
  /** Addresses with at least one tx (confirmed or in the mempool), with their stats. */
  used: Map<string, AddressInfo>;
  /** Confirmed txs of the addresses that changed or are new, oldest first. */
  txs: EsploraTx[];
  /** Counts to store once the wallet's entries up to the final height are stored. */
  counts: AddressCounts;
}

interface RunScan {
  /** False when a block arrived while the run read the stats and txs (balance and txs may disagree). */
  aligned: boolean;
  /** Address → wallet id for every wallet of the source (to split fees between tracked wallets). */
  owners: Map<string, string>;
  wallets: Map<string, WalletScan>;
}

/**
 * One scan per sync run (the runner passes the same context and start to fetchBalances and fetchEntries): the tip,
 * then one stats call per address up to the gap limit, then tx calls only for addresses whose confirmed tx count
 * changed. A failed scan is not repeated in the same run, so a refusing host is never asked twice for it.
 */
const scanFor = perSync((_ctx, read: () => Promise<RunScan>) => read());

export function createBtcSync(ctx: SyncContext, wallets: BtcWallet[], start: RunStart, chunkSize: number, sleep: Sleep) {
  const esplora = esploraFor(ctx, sleep);

  /** Every address up to GAP_LIMIT unused ones in a row, per chain, with one stats call each. */
  async function discover(wallet: BtcWallet): Promise<{ addresses: string[]; used: Map<string, AddressInfo> }> {
    const key = parseExtendedKey(wallet.xpub, wallet.scriptType);
    const addresses: string[] = [];
    const used = new Map<string, AddressInfo>();
    for (const chain of [0, 1] as const) {
      for (let index = 0, unused = 0; unused < GAP_LIMIT; index++) {
        const address = deriveAddress(key, wallet.scriptType, chain, index);
        addresses.push(address);
        const info = await esplora.address(address);
        if (info.chain_stats.tx_count + info.mempool_stats.tx_count > 0) {
          used.set(address, info);
          unused = 0;
        } else unused++;
      }
    }
    return { addresses, used };
  }

  /**
   * Confirmed txs of one address above `after`. Pages newest first until an empty page or older blocks appear (a short
   * page alone does not end the list: some servers page smaller).
   */
  async function txsAbove(address: string, after: number): Promise<EsploraTx[]> {
    const txs: EsploraTx[] = [];
    const seen = new Set<string>();
    for (let afterTxid: string | undefined; ; ) {
      const page = await esplora.confirmedTxs(address, afterTxid);
      txs.push(...page.filter((tx) => heightOf(tx) > after));
      const last = page.at(-1);
      if (!last || heightOf(last) <= after) return txs;
      if (seen.has(last.txid)) throw new Error('The Bitcoin data service sent the same page again');
      seen.add(last.txid);
      afterTxid = last.txid;
    }
  }

  async function runScan(): Promise<RunScan> {
    // The tip is read before any address: a tx that confirms later lies above the final height, and its address's
    // tx count changes, so a later run reads it.
    const tip = await esplora.tipHeight();
    const final = finalHeight(tip, BTC_MIN_CONFIRMATIONS);
    const found = new Map<string, Awaited<ReturnType<typeof discover>>>();
    for (const wallet of wallets) found.set(wallet.id, await discover(wallet));
    const owners = new Map<string, string>();
    for (const [walletId, { addresses }] of found) for (const address of addresses) owners.set(address, walletId);
    const result = new Map<string, WalletScan>();
    for (const wallet of wallets) {
      const known = start.state[wallet.id] ?? {};
      const after = start.heights[wallet.id] ?? -1;
      const end = Math.max(final, after);
      const { used } = found.get(wallet.id)!;
      const txs = new Map<string, EsploraTx>();
      const counts: AddressCounts = {};
      for (const [address, info] of used) {
        const confirmed = info.chain_stats.tx_count;
        if (known[address] === confirmed) {
          counts[address] = confirmed;
          continue;
        }
        // A new address may have txs below the wallet's height that were never stored: all of them are read.
        const read = await txsAbove(address, address in known ? after : -1);
        for (const tx of read) txs.set(tx.txid, tx);
        // Txs above the end are not stored yet, so they do not count. A tx that confirmed after the stats call can only
        // make the count too low, which costs one more tx call next run, never a missed tx.
        counts[address] = Math.max(0, confirmed - read.filter((tx) => heightOf(tx) > end).length);
      }
      const sorted = [...txs.values()].sort((a, b) => heightOf(a) - heightOf(b) || a.txid.localeCompare(b.txid));
      result.set(wallet.id, { end, used, txs: sorted, counts });
    }
    return { aligned: (await esplora.tipHeight()) === tip, owners, wallets: result };
  }

  const scan = () => scanFor(ctx, runScan);

  /**
   * Final entries the wallet has not stored yet, in chunks of whole blocks; the last chunk ends at the wallet's end
   * height and carries the new address counts. A new address can bring txs below `after`: they are sent again with the same ids
   * (stored once), and the height never goes back.
   */
  async function* chunks(wallet: BtcWallet, after: number): AsyncIterable<Chunk> {
    const { owners, wallets: scanned } = await scan();
    const { end, txs: all, counts } = scanned.get(wallet.id)!;
    const txs = all.filter((tx) => heightOf(tx) <= end);
    let entries: RawEntry[] = [];
    for (const [index, tx] of txs.entries()) {
      entries.push(...txEntries(tx, wallet.id, owners));
      const next = txs[index + 1];
      if (entries.length >= chunkSize && next && heightOf(next) !== heightOf(tx)) {
        const height = Math.max(after, heightOf(tx));
        yield { entries, height, scanned: height, assets: [BTC_ASSET] };
        entries = [];
      }
    }
    yield { entries, height: end, scanned: end, assets: [BTC_ASSET], state: counts };
  }

  /** Confirmed balance minus the net of txs with fewer than 6 confirmations, so it matches the stored entries. */
  async function balance(wallet: BtcWallet): Promise<RawBalance> {
    const { aligned, owners, wallets: scanned } = await scan();
    const { end, used, txs } = scanned.get(wallet.id)!;
    let sats = 0n;
    for (const info of used.values()) sats += BigInt(info.chain_stats.funded_txo_sum) - BigInt(info.chain_stats.spent_txo_sum);
    // An address without a tx call has no tx above the end: all its confirmed txs are counted as stored.
    for (const tx of txs.filter((item) => heightOf(item) > end)) {
      const flows = txFlows(tx, wallet.id, owners);
      sats -= flows.received - flows.paid;
    }
    return {
      accountExternalId: wallet.id,
      asset: BTC_ASSET.id,
      amount: formatUnits(sats, BTC_ASSET.decimals),
      time: ctx.now().toISOString(),
      aligned,
      assetInfo: BTC_ASSET,
    };
  }

  return { chunks, balance };
}
