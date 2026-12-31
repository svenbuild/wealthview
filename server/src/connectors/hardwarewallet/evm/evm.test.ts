import { RetryLaterError, type RawEntry } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import blockscoutSwap from '../__fixtures__/blockscout-swap.json';
import etherscanSwap from '../__fixtures__/etherscan-swap.json';
import { fakeContext, FakeExplorer, internalRow, ME, tokenRow, txRow, type FakeChain } from '../__fixtures__/fakes';
import { collect } from '../../testing';
import { parseConfig } from '../config';
import { createHardwareWalletConnector, type WalletCheckpoint, type WalletCursor } from '../index';
import { ONEKEY } from '../brands';
import { chainById } from './chains';
import { evmEntries, tokenAsset } from './account';
import { explorerUsageToday, type ExplorerRow } from './explorer';

const OTHER = '0x1111111111111111111111111111111111111111';
const ROUTER = '0x2222222222222222222222222222222222222222';
const CONTRACT = '0x3333333333333333333333333333333333333333';
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const TKN = '0x4444444444444444444444444444444444444444';
const SPAM = '0x5555555555555555555555555555555555555555';
const hash = (n: number) => `0x${n.toString(16).padStart(2, '0').repeat(32)}`;
const ETH_ID = `evm:1:${ME}`;

const config = (chains: string[]) => ({ evmAddresses: [{ label: 'Main', address: '0x8ba1f109551bD432803012645Ac136ddd64DBA72', chains }] });

/** Ethereum mainnet story, tip 1000: final blocks are up to 937. */
function mainnet(explorer: FakeExplorer, tip = 1000): FakeChain {
  return explorer.chain(1, {
    tip,
    txlist: [
      txRow({ block: 100, hash: hash(1), from: OTHER, to: ME, value: '1000000000000000000' }),
      txRow({ block: 110, hash: hash(2), from: ME, to: OTHER, value: '500000000000000000' }),
      txRow({ block: 120, hash: hash(3), from: ME, to: ROUTER, value: '100000000000000000', gasUsed: '50000', isError: '1' }),
      ...etherscanSwap.txlist,
      txRow({ block: 950, hash: hash(7), from: OTHER, to: ME, value: '300000000000000000' }),
    ],
    txlistinternal: [
      ...etherscanSwap.txlistinternal,
      internalRow({ block: 140, hash: hash(5), from: CONTRACT, to: ME, value: '100000000000000000', traceId: '0' }),
      internalRow({ block: 140, hash: hash(5), from: CONTRACT, to: ME, value: '100000000000000000', traceId: '1' }),
      internalRow({ block: 145, hash: hash(8), from: CONTRACT, to: ME, value: '100000000000000000', traceId: '0', isError: '1' }),
    ],
    tokentx: [
      ...etherscanSwap.tokentx,
      tokenRow({ block: 150, hash: hash(6), from: OTHER, to: ME, value: '10000000000000000000', contract: TKN }),
      tokenRow({ block: 150, hash: hash(6), from: OTHER, to: ME, value: '10000000000000000000', contract: TKN }),
      tokenRow({ block: 160, hash: hash(9), from: OTHER, to: ME, value: '1000', contract: SPAM, symbol: 'CLAIM', statusRep: '2' }),
    ],
    balance: '1210000000000000000',
    tokenBalances: { [USDC]: '500000000', [TKN]: '20000000000000000000' },
  });
}

function setup(chains = ['1'], options = {}) {
  const explorer = new FakeExplorer();
  const sleeps: number[] = [];
  const test = fakeContext([explorer.handler], config(chains));
  const connector = createHardwareWalletConnector(ONEKEY, { sleep: async (ms) => void sleeps.push(ms), ...options });
  return { ...test, explorer, sleeps, connector };
}

const brief = (entries: RawEntry[]) => entries.map((entry) => [entry.externalId, entry.kind, entry.asset, entry.amount]);
const entriesOf = (pages: { entries: RawEntry[] }[]) => pages.flatMap((page) => page.entries);

describe('EVM accounts', () => {
  it('lists one account per address and chain', async () => {
    const { ctx, connector } = setup(['1', '42161']);
    expect(await connector.listAccounts(ctx)).toEqual([
      { externalId: ETH_ID, name: 'Main Ethereum', type: 'wallet', chain: 'evm:1', historyComplete: true },
      { externalId: `evm:42161:${ME}`, name: 'Main Arbitrum', type: 'wallet', chain: 'evm:42161', historyComplete: true },
    ]);
  });

  it('maps receive, send with gas, failed tx, swap, internal calls and token transfers', async () => {
    const { ctx, explorer, connector } = setup();
    mainnet(explorer);
    const pages = await collect(connector, ctx);
    const swap = hash(0xa1);
    expect(brief(entriesOf(pages))).toEqual([
      [hash(1), 'deposit', 'ETH', '1'],
      [hash(2), 'withdrawal', 'ETH', '-0.5'],
      [`${hash(2)}:fee`, 'fee', 'ETH', '-0.00042'],
      // Failed tx: no value moves, only the gas.
      [`${hash(3)}:fee`, 'fee', 'ETH', '-0.001'],
      // DEX swap: one trade group (ETH out, refund in, USDC in) plus the gas.
      [swap, 'trade', 'ETH', '-0.2'],
      [`${swap}:fee`, 'fee', 'ETH', '-0.003'],
      [`${swap}:0_1`, 'trade', 'ETH', '0.01'],
      [`${swap}:${USDC}:${ROUTER}:${ME}:500000000:0`, 'trade', 'USDC', '500'],
      // Two internal calls in one tx stay two entries; the failed internal call moves nothing.
      [`${hash(5)}:0`, 'deposit', 'ETH', '0.1'],
      [`${hash(5)}:1`, 'deposit', 'ETH', '0.1'],
      // Two identical token transfers in one tx stay two entries.
      [`${hash(6)}:${TKN}:${OTHER}:${ME}:10000000000000000000:0`, 'deposit', `EVM:1:${TKN}`, '10'],
      [`${hash(6)}:${TKN}:${OTHER}:${ME}:10000000000000000000:1`, 'deposit', `EVM:1:${TKN}`, '10'],
      [`${hash(9)}:${SPAM}:${OTHER}:${ME}:1000:0`, 'deposit', `EVM:1:${SPAM}`, '0.000000000000001'],
    ]);
    const entries = entriesOf(pages);
    expect(new Set(entries.filter((entry) => entry.txHash === `evm:1:${swap}`).map((entry) => entry.groupId))).toEqual(new Set([`evm:1:${swap}`]));
    // Fewer than 64 confirmations: not emitted.
    expect(entries.some((entry) => entry.externalId === hash(7))).toBe(false);
    expect(pages.at(-1)).toMatchObject({ windowDone: true, checkpoint: { heights: { [ETH_ID]: 937 } } });
    const assets = pages.flatMap((page) => page.assets ?? []);
    expect(assets.find((asset) => asset.id === `EVM:1:${SPAM}`)?.hidden).toBe(true);
    expect(assets.find((asset) => asset.id === `EVM:1:${TKN}`)?.hidden).toBe(false);
    expect(assets.find((asset) => asset.id === 'USDC')).toMatchObject({ symbol: 'USDC', decimals: 6, hidden: false });
  });

  it('emits a tx once it has 64 confirmations', async () => {
    const first = setup();
    mainnet(first.explorer, 1012);
    const firstPages = await collect(first.connector, first.ctx);
    const checkpoint = firstPages.at(-1)!.checkpoint as WalletCheckpoint;
    expect(checkpoint.heights[ETH_ID]).toBe(949);
    const later = setup();
    mainnet(later.explorer, 1013);
    const next = entriesOf(await collect(later.connector, later.ctx, { checkpoint, window: null, cursor: null }));
    // New: only h7. The rest is the re-read of the last day, with the same ids as before.
    const before = entriesOf(firstPages);
    expect(next.filter((entry) => !before.some((old) => old.externalId === entry.externalId)).map((entry) => entry.externalId)).toEqual([hash(7)]);
  });

  it('resumes an interrupted re-read where it stopped, below the checkpoint', async () => {
    const run = () => {
      const test = setup(['1'], { pageSize: 3 });
      mainnet(test.explorer);
      return test;
    };
    const checkpoint = { time: '2026-11-20T00:00:00.000Z', heights: { [ETH_ID]: 937 } };
    const initial = run();
    const first = await collect(initial.connector, initial.ctx, { checkpoint, window: null, cursor: null });
    const cursor = first[0]!.cursor as WalletCursor;
    expect(cursor).toEqual({ heights: { [ETH_ID]: 937 }, scanned: { [ETH_ID]: 119 }, btc: {} });
    // The re-read went on from block 120 (the swap at 130 and later), not from the checkpoint.
    const test = run();
    const resumed = entriesOf(await collect(test.connector, test.ctx, { checkpoint, window: first[0]!.window, cursor }));
    expect(resumed.some((entry) => entry.groupId === `evm:1:${hash(0xa1)}`)).toBe(true);
    expect(resumed.some((entry) => entry.externalId === hash(1))).toBe(false);
  });

  it('picks up a row the explorer indexed late in the next sync', async () => {
    const first = setup();
    const lagging = mainnet(first.explorer);
    lagging.tokentx = lagging.tokentx.filter((row) => row.hash !== hash(0xa1));
    const checkpoint = (await collect(first.connector, first.ctx)).at(-1)!.checkpoint as WalletCheckpoint;
    const later = setup();
    mainnet(later.explorer, 1010);
    const swap = entriesOf(await collect(later.connector, later.ctx, { checkpoint, window: null, cursor: null })).filter((entry) => entry.groupId === `evm:1:${hash(0xa1)}`);
    expect(swap.map((entry) => [entry.kind, entry.asset])).toEqual([
      ['trade', 'ETH'],
      ['fee', 'ETH'],
      ['trade', 'ETH'],
      ['trade', 'USDC'],
    ]);
  });

  it('waits about 15 minutes on fast chains, so the explorer has indexed the block', async () => {
    // Arbitrum: 64 blocks are 16 s; 3600 blocks are 15 min.
    const { ctx, explorer, connector } = setup(['42161']);
    explorer.chain(42161, { tip: 10_000, txlist: [txRow({ block: 9000, hash: hash(21), from: OTHER, to: ME, value: '1' })] });
    const pages = await collect(connector, ctx);
    expect(entriesOf(pages)).toEqual([]);
    expect(pages.at(-1)!.checkpoint).toMatchObject({ heights: { [`evm:42161:${ME}`]: 6401 } });
    for (const chain of [1, 42161, 137, 59144, 10, 8453, 100].map(chainById)) expect(chain.minConfirmations).toBeGreaterThanOrEqual(64);
  });

  it('never cuts a block at a page boundary, also with identical transfers in that block', async () => {
    const { ctx, explorer, connector } = setup(['1'], { pageSize: 3 });
    mainnet(explorer);
    const pages = await collect(connector, ctx);
    const tokenIds = entriesOf(pages)
      .filter((entry) => entry.asset === `EVM:1:${TKN}`)
      .map((entry) => entry.externalId.slice(-2));
    expect(tokenIds).toEqual([':0', ':1']);
    // Same entries as with one big page.
    const big = setup();
    mainnet(big.explorer);
    expect(entriesOf(pages)).toEqual(entriesOf(await collect(big.connector, big.ctx)));
    expect(pages.length).toBeGreaterThan(3);
    // Every page ends right before a block whose rows were held back.
    expect(pages.slice(0, -1).map((page) => (page.cursor as WalletCheckpoint).heights[ETH_ID])).toEqual([119, 139, 144, 159, 937]);

    // One identical transfer on each side of the page limit: the cut block is fetched again as a whole.
    const split = setup(['1'], { pageSize: 3 });
    const same = tokenRow({ block: 150, hash: hash(6), from: OTHER, to: ME, value: '10', contract: TKN });
    split.explorer.chain(1, {
      tokentx: [
        tokenRow({ block: 120, hash: hash(61), from: OTHER, to: ME, value: '1', contract: TKN }),
        tokenRow({ block: 130, hash: hash(62), from: OTHER, to: ME, value: '1', contract: TKN }),
        same,
        same,
      ],
    });
    const splitPages = await collect(split.connector, split.ctx);
    expect(splitPages.map((page) => [page.entries.map((entry) => entry.externalId.slice(-2)), (page.cursor as WalletCheckpoint).heights[ETH_ID]])).toEqual([
      [[':0', ':0'], 149],
      [[':0', ':1'], 937],
      [[], 937],
    ]);
  });

  it('stops with an error when a single block fills a whole page', async () => {
    const { ctx, explorer, connector } = setup(['1'], { pageSize: 2 });
    explorer.chain(1, {
      tokentx: [1, 2, 3].map(() => tokenRow({ block: 150, hash: hash(6), from: OTHER, to: ME, value: '1', contract: TKN })),
    });
    await expect(collect(connector, ctx)).rejects.toThrow('block 150 alone has more than 2 tokentx rows');
  });

  it('gives the same ids whatever the order of identical transfers', () => {
    const chain = chainById(1);
    const [account] = parseConfig(config(['1'])).evm;
    const x = tokenRow({ block: 150, hash: hash(6), from: OTHER, to: ME, value: '5', contract: TKN });
    const y = tokenRow({ block: 150, hash: hash(6), from: OTHER, to: ME, value: '7', contract: TKN });
    const ids = (tokens: ExplorerRow[]) => evmEntries(chain, account!, { txs: [], internals: [], tokens }, new Map()).entries.map((entry) => entry.externalId).sort();
    expect(ids([x, y, x])).toEqual(ids([y, x, x]));
    expect(ids([x, y, x])).toHaveLength(3);
  });

  it('advances the checkpoints of two chains independently', async () => {
    const { ctx, explorer, connector } = setup(['1', '42161']);
    mainnet(explorer);
    explorer.chain(42161, { tip: 8000, txlist: [txRow({ block: 4000, hash: hash(20), from: OTHER, to: ME, value: '2000000000000000000' })] });
    const checkpoint = (await collect(connector, ctx)).at(-1)!.checkpoint as WalletCheckpoint;
    expect(checkpoint.heights).toEqual({ [ETH_ID]: 937, [`evm:42161:${ME}`]: 4401 });

    const next = setup(['1', '42161']);
    mainnet(next.explorer, 1020);
    next.explorer.chain(42161, { tip: 8000, txlist: [txRow({ block: 4000, hash: hash(20), from: OTHER, to: ME, value: '2000000000000000000' })] });
    const pages = await collect(next.connector, next.ctx, { checkpoint, window: null, cursor: null });
    expect(entriesOf(pages).filter((entry) => entry.externalId === hash(7))).toHaveLength(1);
    expect(pages.at(-1)!.checkpoint).toMatchObject({ heights: { [ETH_ID]: 957, [`evm:42161:${ME}`]: 4401 } });
    // The unchanged chain only re-read its last day: the tip and one page per list.
    expect(next.calls.filter((url) => url.searchParams.get('chainid') === '42161').map((url) => url.searchParams.get('action'))).toEqual([
      'eth_blockNumber',
      'txlist',
      'txlistinternal',
      'tokentx',
    ]);
  });

  it('adds the L1 data fee of OP-stack txs from the receipt (Blockscout JSON-RPC)', async () => {
    const { ctx, explorer, connector, calls } = setup(['10']);
    explorer.chain(10, {
      tip: 2000,
      txlist: [
        txRow({ block: 500, hash: hash(30), from: ME, to: OTHER, value: '100000000000000000', gasPrice: '1000000' }),
        txRow({ block: 501, hash: hash(31), from: OTHER, to: ME, value: '100000000000000000', gasPrice: '1000000' }),
      ],
      receipts: { [hash(30)]: { transactionHash: hash(30), status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0xf4240', l1Fee: '0x5af3107a4000' } },
    });
    const entries = entriesOf(await collect(connector, ctx));
    expect(brief(entries)).toEqual([
      [hash(30), 'withdrawal', 'ETH', '-0.1'],
      [`${hash(30)}:fee`, 'fee', 'ETH', '-0.000100021'],
      [hash(31), 'deposit', 'ETH', '0.1'],
    ]);
    const rpc = calls.filter((url) => url.pathname === '/10/json-rpc');
    expect(rpc).toHaveLength(1);
    expect(rpc[0]!.searchParams.get('apikey')).toBe('test-blockscout-key');
    expect(calls.some((url) => url.host === 'api.blockscout.com' && url.searchParams.get('chain_id') === '10')).toBe(true);
  });

  it('puts Etherscan and Blockscout rows through the same normalizer', async () => {
    const run = async (chainId: string, rows: Partial<FakeChain>) => {
      const { ctx, explorer, connector } = setup([chainId]);
      explorer.chain(Number(chainId), { tip: 1000, ...rows });
      return entriesOf(await collect(connector, ctx));
    };
    const fromEtherscan = await run('1', etherscanSwap);
    // Blockscout (Gnosis, native xDAI): older field names transactionHash and index for internal txs, checksum case.
    const fromBlockscout = await run('100', blockscoutSwap as unknown as Partial<FakeChain>);
    const legs = (entries: RawEntry[]) => entries.map((entry) => [entry.kind, entry.amount, entry.time]);
    expect(legs(fromBlockscout)).toEqual(legs(fromEtherscan));
    expect(legs(fromBlockscout)).toHaveLength(4);
    const swap = hash(0xa1);
    expect(fromBlockscout.map((entry) => [entry.externalId, entry.asset])).toEqual([
      [swap, 'XDAI'],
      [`${swap}:fee`, 'XDAI'],
      [`${swap}:1`, 'XDAI'],
      [`${swap}:${USDC}:${ROUTER}:${ME}:500000000:0`, `EVM:100:${USDC}`],
    ]);
  });

  it('fails instead of guessing when a row has no stable id or no block number', async () => {
    const noTrace = setup();
    const internal = internalRow({ block: 140, hash: hash(5), from: CONTRACT, to: ME, value: '1', traceId: '0' });
    noTrace.explorer.chain(1, { txlistinternal: [{ ...internal, traceId: undefined }] });
    await expect(collect(noTrace.connector, noTrace.ctx)).rejects.toThrow('txlistinternal row without a stable id');
    const noBlock = setup();
    noBlock.explorer.chain(1, { txlist: [{ ...txRow({ block: 100, hash: hash(1), from: OTHER, to: ME, value: '1' }), blockNumber: '' }] });
    await expect(collect(noBlock.connector, noBlock.ctx)).rejects.toThrow(`txlist row ${hash(1)} without block or time`);
  });

  it('hides a token without valid decimals (ERC-20 default 0) instead of stopping the sync', async () => {
    const { ctx, explorer, connector } = setup();
    explorer.chain(1, { tokentx: [tokenRow({ block: 150, hash: hash(6), from: OTHER, to: ME, value: '7', contract: TKN, decimals: '' })] });
    const pages = await collect(connector, ctx);
    expect(brief(entriesOf(pages))).toEqual([[`${hash(6)}:${TKN}:${OTHER}:${ME}:7:0`, 'deposit', `EVM:1:${TKN}`, '7']]);
    expect(pages.flatMap((page) => page.assets ?? []).find((asset) => asset.id === `EVM:1:${TKN}`)).toMatchObject({ decimals: 0, hidden: true });
    expect((await connector.fetchBalances!(ctx)).map((balance) => balance.asset)).toEqual(['ETH']);
  });

  it('uses the fixed decimals of known tokens and hides decimals above the ERC-20 limit', async () => {
    const { ctx, explorer, connector } = setup();
    explorer.chain(1, {
      tokentx: [
        tokenRow({ block: 150, hash: hash(6), from: OTHER, to: ME, value: '1000000', contract: USDC, symbol: 'USDC', decimals: '' }),
        tokenRow({ block: 151, hash: hash(7), from: OTHER, to: ME, value: '1', contract: TKN, decimals: '99999999999' }),
      ],
    });
    const pages = await collect(connector, ctx);
    expect(brief(entriesOf(pages)).map(([, , asset, amount]) => [asset, amount])).toEqual([
      ['USDC', '1'],
      [`EVM:1:${TKN}`, '1'],
    ]);
    expect(pages.flatMap((page) => page.assets ?? []).find((asset) => asset.id === `EVM:1:${TKN}`)).toMatchObject({ decimals: 0, hidden: true });
  });

  it('books only the gas of a reverted tx, also when a call inside it succeeded', () => {
    const chain = chainById(1);
    const [account] = parseConfig(config(['1'])).evm;
    const { entries } = evmEntries(
      chain,
      account!,
      {
        txs: [txRow({ block: 10, hash: hash(51), from: ME, to: ROUTER, value: '1000', isError: '1' })],
        internals: [internalRow({ block: 10, hash: hash(51), from: ROUTER, to: ME, value: '400', traceId: '0' })],
        tokens: [tokenRow({ block: 10, hash: hash(51), from: ROUTER, to: ME, value: '5', contract: TKN })],
      },
      new Map(),
    );
    expect(brief(entries)).toEqual([[`${hash(51)}:fee`, 'fee', 'ETH', '-0.00042']]);
    // A known token keeps its shared id visible, whatever a single row says.
    expect(tokenAsset(chain, tokenRow({ block: 1, hash: hash(52), from: OTHER, to: ME, value: '1', contract: USDC, statusRep: '2' }))).toMatchObject({ id: 'USDC', hidden: false });
  });

  it('hides scam tokens look-alike letters, advertising, a copied coin symbol', () => {
    const chain = chainById(137);
    const token = (contract: string, symbol: string, name = symbol) => tokenAsset(chain, { ...tokenRow({ block: 1, hash: hash(53), from: OTHER, to: ME, value: '1', contract, symbol }), tokenName: name } as ExplorerRow);
    const spam = (index: number) => `0x${String(index).padStart(40, '5')}`;
    expect(token(spam(1), 'РOL').hidden).toBe(true);
    expect(token(spam(2), '$ Free Claim and Play').hidden).toBe(true);
    expect(token(spam(3), 'exPOL', 'exPOL - https://airdrop.example').hidden).toBe(true);
    expect(token(spam(4), 'WPOL', 'Wrapped POL').hidden).toBe(true);
    expect(token(chain.wrapped.contract, 'WPOL', 'Wrapped POL').hidden).toBe(false);
    expect(token(spam(5), 'JOE', 'JoeToken').hidden).toBe(false);
    expect(token(spam(6), 'USDC.e', 'USD Coin').hidden).toBe(false);
  });

  it('a name or symbol as long as a book is cut', () => {
    const long = 'A'.repeat(100_000);
    const asset = tokenAsset(chainById(1)!, { ...tokenRow({ block: 1, hash: hash(54), from: OTHER, to: ME, value: '1', contract: TKN, symbol: long }), tokenName: long } as ExplorerRow);
    expect([asset.symbol.length, asset.name.length]).toEqual([80, 80]);
  });

  it('books only the gas of a contract creation (to is null)', () => {
    const chain = chainById(1);
    const [account] = parseConfig(config(['1'])).evm;
    const creation = { ...txRow({ block: 10, hash: hash(60), from: ME, to: '' }), to: null };
    const { entries } = evmEntries(chain, account!, { txs: [creation], internals: [], tokens: [] }, new Map());
    expect(brief(entries)).toEqual([[`${hash(60)}:fee`, 'fee', 'ETH', '-0.00042']]);
  });

  it('does not call a full refund plus a received token a trade', () => {
    const chain = chainById(1);
    const [account] = parseConfig(config(['1'])).evm;
    const { entries } = evmEntries(
      chain,
      account!,
      {
        txs: [txRow({ block: 10, hash: hash(50), from: ME, to: ROUTER, value: '1000' })],
        internals: [internalRow({ block: 10, hash: hash(50), from: ROUTER, to: ME, value: '1000', traceId: '0' })],
        tokens: [tokenRow({ block: 10, hash: hash(50), from: ROUTER, to: ME, value: '5', contract: TKN })],
      },
      new Map(),
    );
    expect(entries.map((entry) => entry.kind)).toEqual(['withdrawal', 'fee', 'deposit', 'deposit']);
  });

  it('books only the L2 gas with a warning when a receipt has no l1Fee, and fails while there is no receipt', async () => {
    const sent = txRow({ block: 500, hash: hash(30), from: ME, to: OTHER, value: '100000000000000000', gasPrice: '1000000' });
    const { ctx, explorer, connector, warnings } = setup(['8453']);
    explorer.chain(8453, { tip: 2000, txlist: [sent], receipts: { [hash(30)]: { transactionHash: hash(30), status: '0x1' } } });
    expect(brief(entriesOf(await collect(connector, ctx)))).toEqual([
      [hash(30), 'withdrawal', 'ETH', '-0.1'],
      [`${hash(30)}:fee`, 'fee', 'ETH', '-0.000000021'],
    ]);
    expect(warnings).toEqual(['OP-stack receipt without l1Fee, only the L2 gas is booked']);
    // The next sync re-reads the block and fetches the receipt again, but warns only for new blocks.
    const again = setup(['8453']);
    again.explorer.chain(8453, { tip: 2000, txlist: [sent], receipts: { [hash(30)]: { transactionHash: hash(30), status: '0x1' } } });
    const reread = await collect(again.connector, again.ctx, { checkpoint: { time: '', heights: { [`evm:8453:${ME}`]: 1551 } }, window: null, cursor: null });
    expect(entriesOf(reread)).toHaveLength(2);
    expect(again.calls.filter((url) => url.pathname === '/8453/json-rpc')).toHaveLength(1);
    expect(again.warnings).toEqual([]);
    const missing = setup(['8453']);
    missing.explorer.chain(8453, { tip: 2000, txlist: [sent] });
    await expect(collect(missing.connector, missing.ctx)).rejects.toThrow(`Blockscout (Base): no receipt for ${hash(30)}`);
  });

  it('retries the rate-limit answer that comes with HTTP 200', async () => {
    const { ctx, explorer, connector, sleeps } = setup();
    mainnet(explorer);
    explorer.rateLimited = 2;
    expect(entriesOf(await collect(connector, ctx))).toHaveLength(13);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('books the wrapped coin of a direct wrap and unwrap (no tokentx row), never twice when the explorer lists one, and reads its balance', async () => {
    const WPOL = '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270';
    const WPOL_ID = `EVM:137:${WPOL}`;
    const MINTER = '0x0000000000000000000000000000000000000000';
    const ONE = '1000000000000000000';
    const { ctx, explorer, connector } = setup(['137']);
    explorer.chain(137, {
      tip: 2000,
      txlist: [
        txRow({ block: 100, hash: hash(1), from: ME, to: WPOL, value: ONE }),
        // withdraw(0.4): no value sent, the contract sends POL back.
        txRow({ block: 110, hash: hash(2), from: ME, to: WPOL, value: '0' }),
        // An explorer that lists the mint as a token transfer (Blockscout style).
        txRow({ block: 120, hash: hash(3), from: ME, to: WPOL, value: '200000000000000000' }),
      ],
      txlistinternal: [internalRow({ block: 110, hash: hash(2), from: WPOL, to: ME, value: '400000000000000000', traceId: '0' })],
      tokentx: [tokenRow({ block: 120, hash: hash(3), from: MINTER, to: ME, value: '200000000000000000', contract: WPOL, symbol: 'WPOL', decimals: '18' })],
    });
    const minted = `${[hash(3), WPOL, MINTER, ME, '200000000000000000'].join(':')}:0`;
    expect(brief(entriesOf(await collect(connector, ctx)).filter((entry) => entry.kind !== 'fee'))).toEqual([
      [hash(1), 'trade', 'POL', '-1'],
      [`${hash(1)}:wrap`, 'trade', WPOL_ID, '1'],
      [`${hash(2)}:0`, 'trade', 'POL', '0.4'],
      [`${hash(2)}:0:unwrap`, 'trade', WPOL_ID, '-0.4'],
      [hash(3), 'trade', 'POL', '-0.2'],
      [minted, 'trade', WPOL_ID, '0.2'],
    ]);

    // A wrapped balance no tokentx row names is read too; none is reported for an account without any.
    const unlisted = setup(['137']);
    unlisted.explorer.chain(137, { tip: 2000, txlist: [txRow({ block: 100, hash: hash(1), from: ME, to: WPOL, value: ONE })], tokenBalances: { [WPOL]: ONE } });
    const balances = await unlisted.connector.fetchBalances!(unlisted.ctx);
    expect(balances.find((balance) => balance.asset === WPOL_ID)).toMatchObject({ amount: '1', aligned: true });
    const none = setup(['137']);
    none.explorer.chain(137, { tip: 2000 });
    expect((await none.connector.fetchBalances!(none.ctx)).map((balance) => balance.asset)).toEqual(['POL']);
  });

  it('counts every explorer call per UTC day and stops calmly until the next day once the day budget is used up', async () => {
    explorerUsageToday.clear();
    try {
      const { ctx, explorer, connector, calls } = setup();
      mainnet(explorer);
      await collect(connector, ctx);
      expect(explorerUsageToday.get('api.etherscan.io')).toEqual({ day: '2026-11-21', used: calls.filter((url) => url.host === 'api.etherscan.io').length });

      explorerUsageToday.set('api.etherscan.io', { day: '2026-11-21', used: 40_000 });
      const stopped = await collect(connector, ctx).catch((error: unknown) => error);
      expect(stopped).toBeInstanceOf(RetryLaterError);
      expect(stopped).toMatchObject({ message: "Today's share of the free Etherscan quota is used up; the sync goes on tomorrow.", retryAt: new Date('2026-11-22T00:00:00.000Z') });
      // A new day has a new budget.
      explorerUsageToday.set('api.etherscan.io', { day: '2026-11-20', used: 40_000 });
      expect(entriesOf(await collect(connector, ctx))).toHaveLength(13);
    } finally {
      explorerUsageToday.clear();
    }
  });

  it('counts Blockscout in credits (20 a call) and every attempt the HTTP layer sends, its retries too', async () => {
    explorerUsageToday.clear();
    try {
      const explorer = new FakeExplorer();
      explorer.chain(10);
      // The first Blockscout call is answered with a 503 once; the HTTP layer sends it again.
      let failed = false;
      const once = (url: URL) => (url.host === 'api.blockscout.com' && !failed ? ((failed = true), new Response('busy', { status: 503 })) : null);
      const { ctx, calls } = fakeContext([once, explorer.handler], config(['10']));
      const connector = createHardwareWalletConnector(ONEKEY, { sleep: async () => {} });
      await collect(connector, ctx);
      const attempts = calls.filter((url) => url.host === 'api.blockscout.com').length;
      expect(failed).toBe(true);
      expect(explorerUsageToday.get('api.blockscout.com')).toEqual({ day: '2026-11-21', used: 20 * attempts });
      // 40 % of the 100,000 free credits: a call that would pass 40,000 is not sent.
      explorerUsageToday.set('api.blockscout.com', { day: '2026-11-21', used: 39_990 });
      await expect(collect(connector, ctx)).rejects.toBeInstanceOf(RetryLaterError);
    } finally {
      explorerUsageToday.clear();
    }
  });

  it('says that Base needs a paid Blockscout plan when the key has none (HTTP 402)', async () => {
    const refused = (url: URL) => (url.host === 'api.blockscout.com' ? Response.json({ error: 'plan' }, { status: 402 }) : null);
    const { ctx, calls } = fakeContext([refused], config(['8453']));
    const connector = createHardwareWalletConnector(ONEKEY, { sleep: async () => {} });
    const message = 'Base needs a paid Blockscout plan, and this API key has none. Use a paid key, or remove Base from this source.';
    expect(await connector.test(ctx)).toEqual({ ok: false, message });
    await expect(collect(connector, ctx)).rejects.toThrow(message);
    expect(calls).toHaveLength(2);
  });

  it('fails the sync with the explorer message for other errors and without a key', async () => {
    const { ctx, connector } = setup(['1']);
    await expect(collect(connector, ctx)).rejects.toThrow('Ethereum needs a paid Etherscan plan, and this API key has none');
    const keyless = setup(['1']);
    keyless.ctx.secrets = {};
    await expect(collect(keyless.connector, keyless.ctx)).rejects.toThrow('Ethereum needs the Etherscan API key');
    // Status "0" with an empty list is "no records" only with a "No ... found" message.
    const notOk = setup(['1']);
    notOk.explorer.chain(1);
    notOk.explorer.answerOverride = { status: '0', message: 'NOTOK', result: [] };
    await expect(collect(notOk.connector, notOk.ctx)).rejects.toThrow('Etherscan (Ethereum): NOTOK');
  });

  it('reports balances, not aligned while the asset moved in a block that is not final', async () => {
    const { ctx, explorer, connector } = setup();
    const chain = mainnet(explorer);
    chain.tokentx.push(tokenRow({ block: 990, hash: hash(40), from: OTHER, to: ME, value: '1', contract: TKN }));
    const balances = await connector.fetchBalances!(ctx);
    expect(balances.map((balance) => [balance.asset, balance.amount, balance.aligned])).toEqual([
      ['ETH', '1.21', false],
      ['USDC', '500', true],
      [`EVM:1:${TKN}`, '20', false],
    ]);
    expect(balances.every((balance) => balance.accountExternalId === ETH_ID && balance.assetInfo)).toBe(true);
  });

  it('still reads the balance of a token hidden as a scam (a row stored visible earlier must not drop to 0)', async () => {
    const { ctx, explorer, connector } = setup();
    const chain = mainnet(explorer);
    const fake = `0x${'f'.repeat(40)}`;
    chain.tokentx.push(tokenRow({ block: 170, hash: hash(41), from: OTHER, to: ME, value: '5', contract: fake, symbol: 'USDT' }));
    chain.tokenBalances![fake] = '0';
    const balances = await connector.fetchBalances!(ctx);
    expect(balances.find((balance) => balance.asset === `EVM:1:${fake}`)).toMatchObject({ amount: '0', assetInfo: { hidden: true } });
    // The explorer's own spam rating still saves the call.
    expect(balances.some((balance) => balance.asset === `EVM:1:${SPAM}`)).toBe(false);
  });

  it('reports a token whose balance call fails as not aligned, and keeps the others', async () => {
    const { ctx, explorer, connector, warnings } = setup();
    const chain = mainnet(explorer);
    chain.revertingTokens = [TKN];
    const balances = await connector.fetchBalances!(ctx);
    expect(balances.map((balance) => balance.asset)).toEqual(['ETH', 'USDC', `EVM:1:${TKN}`]);
    expect(balances.find((balance) => balance.asset === `EVM:1:${TKN}`)).toMatchObject({ amount: '0', aligned: false });
    expect(warnings).toEqual(['Token balance not available']);
    // A known token's error fails the sync.
    const known = setup();
    mainnet(known.explorer).revertingTokens = [USDC];
    await expect(known.connector.fetchBalances!(known.ctx)).rejects.toThrow('execution reverted');
  });

  it('sees a movement that arrives while the balances are read', async () => {
    const explorer = new FakeExplorer();
    const chain = explorer.chain(1, { tip: 1000, txlist: [txRow({ block: 100, hash: hash(1), from: OTHER, to: ME, value: '1' })], balance: '2' });
    const { ctx } = fakeContext(
      [
        (url, init) => {
          // A new tx lands right after the balance call: the balance may include it, so it must not count as aligned.
          if (url.searchParams.get('action') === 'balance') chain.txlist.push(txRow({ block: 1001, hash: hash(70), from: OTHER, to: ME, value: '1' }));
          return explorer.handler(url, init);
        },
      ],
      config(['1']),
    );
    expect((await createHardwareWalletConnector(ONEKEY).fetchBalances!(ctx)).map((balance) => [balance.asset, balance.aligned])).toEqual([['ETH', false]]);
  });
});
