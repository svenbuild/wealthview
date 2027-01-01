import Big from 'big.js';
import { RetryLaterError, type EntryPage, type FetchStart, type RawEntry, type SyncContext } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import { blockTimeIso, fakeContext, FakeEsplora, ZPUB, type FakeBtcTx } from '../__fixtures__/fakes';
import { collect } from '../../testing';
import { createHardwareWalletConnector, type WalletCheckpoint } from '../index';
import { ONEKEY } from '../brands';
import { deriveAddress, parseExtendedKey, type ScriptType } from './derive';
import { MAX_REFUSALS, REST_MS } from './esplora';
import { splitFee } from './wallet';

// Official test vectors (mnemonic "abandon abandon ... about", account 0).
const XPUB_44 = 'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj';
const YPUB_49 = 'ypub6Ww3ibxVfGzLrAH1PNcjyAWenMTbbAosGNB6VvmSEgytSER9azLDWCxoJwW7Ke7icmizBMXrzBx9979FfaHxHcrArf3zbeJJJUZPf663zsP';
const XPUB_86 = 'xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ';

const address = (key: string, type: ScriptType, chain: 0 | 1, index: number) => deriveAddress(parseExtendedKey(key, type), type, chain, index);

describe('address derivation', () => {
  it('matches the BIP84 test vector', () => {
    expect(address(ZPUB, 'p2wpkh', 0, 0)).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
    expect(address(ZPUB, 'p2wpkh', 0, 1)).toBe('bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g');
    expect(address(ZPUB, 'p2wpkh', 1, 0)).toBe('bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el');
  });

  it('matches the BIP44, BIP49 and BIP86 test vectors', () => {
    expect(address(XPUB_44, 'p2pkh', 0, 0)).toBe('1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA');
    expect(address(YPUB_49, 'p2sh-p2wpkh', 0, 0)).toBe('37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf');
    expect(address(XPUB_86, 'p2tr', 0, 0)).toBe('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr');
    expect(address(XPUB_86, 'p2tr', 0, 1)).toBe('bc1p4qhjn9zdvkux4e44uhx8tc55attvtyu358kutcqkudyccelu0was9fqzwh');
    expect(address(XPUB_86, 'p2tr', 1, 0)).toBe('bc1p3qkhfews2uk44qtvauqyr2ttdsw7svhkl9nkm9s9c3x4ax5h60wqwruhk7');
  });

  it('rejects private keys, unknown prefixes and a prefix that doesn\'t match the address type', () => {
    expect(() => parseExtendedKey(ZPUB, 'p2pkh')).toThrow("doesn't match");
    expect(() => parseExtendedKey(`t${ZPUB.slice(1)}`, 'p2wpkh')).toThrow('Only xpub');
    expect(() => parseExtendedKey(`${ZPUB.slice(0, -1)}t`, 'p2wpkh')).toThrow('Invalid extended public key');
    expect(() => parseExtendedKey('xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi', 'p2pkh')).toThrow('Only xpub');
  });
});

describe('fee split', () => {
  it('splits by input value in whole satoshis and keeps the total', () => {
    const shares = splitFee(1000n, new Map([['a', 38_000n], ['b', 60_000n]]));
    expect(shares).toEqual(new Map([['a', 388n], ['b', 612n]]));
    const even = splitFee(1001n, new Map([['b', 1n], ['a', 1n]]));
    expect(even).toEqual(new Map([['a', 501n], ['b', 500n]]));
  });
});

// Wallet A: BIP84 vector. Wallet B: BIP86 vector (a second tracked xpub of the same source).
const A_ID = `btc:p2wpkh:${ZPUB}`;
const B_ID = `btc:p2tr:${XPUB_86}`;
const a = (chain: 0 | 1, index: number) => address(ZPUB, 'p2wpkh', chain, index);
const b0 = address(XPUB_86, 'p2tr', 0, 0);
const EXT = 'bc1qexternal0000000000000000000000000000';
const config = {
  btcWallets: [
    { label: 'Savings', xpub: ZPUB, scriptType: 'p2wpkh' },
    { label: 'Taproot', xpub: XPUB_86, scriptType: 'p2tr' },
  ],
};

function story(): FakeBtcTx[] {
  return [
    // Receive.
    { txid: 't1', height: 900, fee: 1000, inputs: [{ address: EXT, value: 100_000 }], outputs: [{ address: a(0, 0), value: 50_000 }, { address: EXT, value: 49_000 }] },
    // Send with change and fee.
    { txid: 't2', height: 901, fee: 1000, inputs: [{ address: a(0, 0), value: 50_000 }], outputs: [{ address: EXT, value: 30_000 }, { address: a(1, 0), value: 19_000 }] },
    // Pays an input but receives more (payjoin-like): principal is a deposit, the wallet still carries the fee.
    {
      txid: 't3',
      height: 902,
      fee: 1000,
      inputs: [{ address: a(1, 0), value: 19_000 }, { address: EXT, value: 81_000 }],
      outputs: [{ address: a(0, 1), value: 99_000 }],
    },
    // Self-send between own addresses (seen under two addresses): only the fee.
    { txid: 't4', height: 903, fee: 500, inputs: [{ address: a(0, 1), value: 99_000 }], outputs: [{ address: a(0, 0), value: 98_500 }] },
    // From wallet A to tracked wallet B: fee once (on A), same tx hash on both sides.
    { txid: 't5', height: 904, fee: 500, inputs: [{ address: a(0, 0), value: 98_500 }], outputs: [{ address: b0, value: 60_000 }, { address: a(1, 1), value: 38_000 }] },
    // Both wallets pay inputs: fee split by input value.
    { txid: 't6', height: 905, fee: 1000, inputs: [{ address: a(1, 1), value: 38_000 }, { address: b0, value: 60_000 }], outputs: [{ address: EXT, value: 97_000 }] },
    // 5 confirmations at tip 1000: not final yet.
    { txid: 't7', height: 996, fee: 200, inputs: [{ address: EXT, value: 20_000 }], outputs: [{ address: a(0, 0), value: 10_000 }, { address: EXT, value: 9_800 }] },
    // In the mempool.
    { txid: 't8', height: null, fee: 200, inputs: [{ address: EXT, value: 5_000 }], outputs: [{ address: a(0, 2), value: 4_800 }] },
  ];
}

function setup(tip = 1000, txs = story()) {
  const esplora = new FakeEsplora(tip, txs);
  const test = fakeContext([esplora.handler], config);
  return { ...test, esplora, connector: createHardwareWalletConnector(ONEKEY) };
}

const brief = (entries: RawEntry[]) => entries.map((entry) => [entry.accountExternalId === A_ID ? 'A' : 'B', entry.externalId, entry.kind, entry.amount]);

/** Net amount of one wallet's entries. */
const total = (entries: RawEntry[], id: string) =>
  entries.filter((entry) => entry.accountExternalId === id).reduce((sum, entry) => sum.plus(entry.amount), new Big(0));

describe('Bitcoin wallets', () => {
  it('lists one account per xpub', async () => {
    const { ctx, connector } = setup();
    expect(await connector.listAccounts(ctx)).toEqual([
      { externalId: A_ID, name: 'Savings', type: 'wallet', chain: 'btc', historyComplete: true },
      { externalId: B_ID, name: 'Taproot', type: 'wallet', chain: 'btc', historyComplete: true },
    ]);
  });

  it('maps every tx case to the right entries, only final txs', async () => {
    const { ctx, connector } = setup();
    const pages = await collect(connector, ctx);
    const entries = pages.flatMap((page) => page.entries);
    expect(brief(entries)).toEqual([
      ['A', 't1', 'deposit', '0.0005'],
      ['A', 't2', 'withdrawal', '-0.0003'],
      ['A', 't2:fee', 'fee', '-0.00001'],
      ['A', 't3', 'deposit', '0.00081'],
      ['A', 't3:fee', 'fee', '-0.00001'],
      ['A', 't4:fee', 'fee', '-0.000005'],
      ['A', 't5', 'withdrawal', '-0.0006'],
      ['A', 't5:fee', 'fee', '-0.000005'],
      ['A', 't6', 'withdrawal', '-0.00037612'],
      ['A', 't6:fee', 'fee', '-0.00000388'],
      ['B', 't5', 'deposit', '0.0006'],
      ['B', 't6', 'withdrawal', '-0.00059388'],
      ['B', 't6:fee', 'fee', '-0.00000612'],
    ]);
    const t5 = entries.filter((entry) => entry.groupId === 'btc:t5');
    expect(new Set(t5.map((entry) => entry.txHash))).toEqual(new Set(['btc:t5']));
    expect(t5.filter((entry) => entry.kind === 'fee')).toHaveLength(1);
    expect(entries[0]!.time).toBe(blockTimeIso(900));
    // Legs of each wallet sum to its balance change (wallet A ends at 0, B at 0 after t6).
    expect(total(entries, A_ID).toString()).toBe('0');
    expect(total(entries, B_ID).toString()).toBe('0');
    expect(pages.at(-1)).toMatchObject({ windowDone: true, checkpoint: { heights: { [A_ID]: 995, [B_ID]: 995 } } });
    expect(new Set(pages.flatMap((page) => page.assets ?? []).map((asset) => asset.id))).toEqual(new Set(['BTC']));
    expect(new Set(entries.map((entry) => entry.asset))).toEqual(new Set(['BTC']));
  });

  it('emits a tx with 5 confirmations only once it has 6', async () => {
    const first = setup(1000);
    const pages = await collect(first.connector, first.ctx);
    const checkpoint = pages.at(-1)!.checkpoint as WalletCheckpoint;
    expect(pages.flatMap((page) => page.entries).some((entry) => entry.externalId === 't7')).toBe(false);

    const later = setup(1001);
    const next = await collect(later.connector, later.ctx, { checkpoint, window: null, cursor: null });
    expect(brief(next.flatMap((page) => page.entries))).toEqual([['A', 't7', 'deposit', '0.0001']]);
    expect(next.at(-1)!.window.from).toBe(checkpoint.time);
  });

  it('ends the balance and the entries of one run at the same final height, also when a block arrives in between', async () => {
    const { ctx, connector, esplora } = setup(1000);
    const balances = await connector.fetchBalances!(ctx);
    // t7 has 5 confirmations at tip 1000 and 6 at tip 1001.
    esplora.tip = 1001;
    const entries = (await collect(connector, ctx)).flatMap((page) => page.entries);
    expect(entries.some((entry) => entry.externalId === 't7')).toBe(false);
    expect(balances.find((balance) => balance.accountExternalId === A_ID)!.amount).toBe(total(entries, A_ID).toFixed());
  });

  it('scans once per run: a failed scan fails balances and entries without asking again', async () => {
    const esplora = new FakeEsplora(1000, story());
    const { ctx, calls } = fakeContext(
      [(url, init) => (url.pathname.endsWith('/blocks/tip/height') ? new Response('bad', { status: 400 }) : esplora.handler(url, init))],
      config,
    );
    const connector = createHardwareWalletConnector(ONEKEY);
    await expect(connector.fetchBalances!(ctx)).rejects.toThrow('Esplora tip height failed');
    await expect(collect(connector, ctx)).rejects.toThrow('Esplora tip height failed');
    expect(calls).toHaveLength(1);
  });

  it('an unchanged wallet costs the tip, one stats call per address up to the gap and one tip check, no tx call', async () => {
    const first = setup(1000);
    const checkpoint = (await collect(first.connector, first.ctx)).at(-1)!.checkpoint as WalletCheckpoint;
    const again = setup(1000);
    const start = { checkpoint, window: null, cursor: null };
    await again.connector.fetchBalances!(again.ctx, start);
    const pages = await collect(again.connector, again.ctx, start);
    expect(pages.flatMap((page) => page.entries)).toEqual([]);
    expect(pages.at(-1)).toMatchObject({ windowDone: true, checkpoint: { heights: checkpoint.heights, btc: checkpoint.btc } });
    // Wallet A: receive 0..2 used + 20, change 0..1 used + 20; wallet B: 0 used + 20, change 20. t7 (not final) is the
    // only change since the checkpoint: one tx call for its address.
    const paths = again.calls.map((url) => url.pathname);
    expect(paths.filter((path) => path === '/api/blocks/tip/height')).toHaveLength(2);
    expect(paths.filter((path) => /^\/api\/address\/[^/]+$/.test(path))).toHaveLength(23 + 22 + 21 + 20);
    expect(paths.filter((path) => path.includes('/txs/chain'))).toEqual([`/api/address/${a(0, 0)}/txs/chain`]);
    expect(again.calls).toHaveLength(2 + 86 + 1);
  });

  it('never skips a payment that confirms during the scan, also for the second wallet', async () => {
    const late: FakeBtcTx = { txid: 'late', height: 1001, fee: 100, inputs: [{ address: EXT, value: 2000 }], outputs: [{ address: address(XPUB_86, 'p2tr', 0, 1), value: 1900 }] };
    const esplora = new FakeEsplora(1000, story());
    let arrived = false;
    const first = fakeContext(
      [
        (url, init) => {
          // After discovery (first tx list call) a payment to a fresh address of wallet B confirms and many blocks follow.
          if (!arrived && url.pathname.includes('/txs/chain')) {
            arrived = true;
            esplora.txs.push(late);
            esplora.tip = 1100;
          }
          return esplora.handler(url, init);
        },
      ],
      config,
    );
    const pages = await collect(createHardwareWalletConnector(ONEKEY), first.ctx);
    const checkpoint = pages.at(-1)!.checkpoint as WalletCheckpoint;
    expect(checkpoint.heights[B_ID]).toBe(995);
    const next = setup(1100, [...story(), late]);
    const entries = (await collect(next.connector, next.ctx, { checkpoint, window: null, cursor: null })).flatMap((page) => page.entries);
    expect(brief(entries)).toEqual([
      ['A', 't7', 'deposit', '0.0001'],
      ['B', 'late', 'deposit', '0.000019'],
    ]);
  });

  it('stops discovery after 20 unused addresses in a row', async () => {
    const txs: FakeBtcTx[] = [
      { txid: 'r0', height: 10, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 0), value: 900 }] },
      { txid: 'r5', height: 11, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 5), value: 900 }] },
      // Index 26 lies beyond the gap of 20 after index 5: never found.
      { txid: 'r26', height: 12, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 26), value: 900 }] },
    ];
    const esplora = new FakeEsplora(1000, txs);
    const { ctx, calls } = fakeContext([esplora.handler], { btcWallets: [config.btcWallets[0]] });
    const entries = (await collect(createHardwareWalletConnector(ONEKEY), ctx)).flatMap((page) => page.entries);
    expect(entries.map((entry) => entry.externalId)).toEqual(['r0', 'r5']);
    const queried = calls.filter((url) => /^\/api\/address\/[^/]+$/.test(url.pathname)).map((url) => url.pathname.split('/')[3]);
    expect(queried.filter((item) => item === a(0, 25))).toHaveLength(1);
    expect(queried).not.toContain(a(0, 26));
    expect(queried).toHaveLength(26 + 20);
  });

  it('pages through more than 25 txs of one address', async () => {
    const txs: FakeBtcTx[] = Array.from({ length: 30 }, (_, index) => ({
      txid: `p${String(index).padStart(2, '0')}`,
      height: 100 + index,
      fee: 100,
      inputs: [{ address: EXT, value: 1000 }],
      outputs: [{ address: a(0, 0), value: 900 }],
    }));
    const esplora = new FakeEsplora(1000, txs);
    const { ctx, calls } = fakeContext([esplora.handler], { btcWallets: [config.btcWallets[0]] });
    const entries = (await collect(createHardwareWalletConnector(ONEKEY), ctx)).flatMap((page) => page.entries);
    expect(entries.map((entry) => entry.externalId)).toEqual(txs.map((tx) => tx.txid));
    // Two pages and one empty page that ends the list.
    expect(calls.filter((url) => url.pathname.includes('/txs/chain')).map((url) => url.pathname.split('/').length)).toEqual([6, 7, 7]);

    // A server with smaller pages: paging goes on until all confirmed txs of the address are read.
    const small = new FakeEsplora(1000, txs, 'https://mempool.space/api', 10);
    const smallRun = fakeContext([small.handler], { btcWallets: [config.btcWallets[0]] });
    const smallEntries = (await collect(createHardwareWalletConnector(ONEKEY), smallRun.ctx)).flatMap((page) => page.entries);
    expect(smallEntries.map((entry) => entry.externalId)).toEqual(txs.map((tx) => tx.txid));
    expect(smallRun.calls.filter((url) => url.pathname.includes('/txs/chain'))).toHaveLength(4);
  });

  it('ends when a server sends the same page again and again', async () => {
    const txs: FakeBtcTx[] = [{ txid: 'p1', height: 100, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 0), value: 900 }] }];
    const esplora = new FakeEsplora(1000, txs);
    let pages = 0;
    // Knows no "after this one": every page is the first.
    const first = (url: URL) => (url.pathname.includes('/txs/chain/') ? (++pages > 20 ? new Response('', { status: 400 }) : esplora.handler(new URL(url.href.replace(/(chain)\/.*/, '$1')), {})) : esplora.handler(url, {}));
    const { ctx } = fakeContext([first], { btcWallets: [config.btcWallets[0]] });
    await expect(collect(createHardwareWalletConnector(ONEKEY), ctx)).rejects.toThrow('same page');
    expect(pages).toBe(1);
  });

  it('pages whole blocks and resumes from window and cursor', async () => {
    const txs: FakeBtcTx[] = [
      { txid: 'k1', height: 50, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 0), value: 900 }] },
      { txid: 'k2', height: 51, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 0), value: 900 }] },
      { txid: 'k3', height: 51, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 1), value: 900 }] },
      { txid: 'k4', height: 52, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 1), value: 900 }] },
    ];
    const run = () => {
      const esplora = new FakeEsplora(1000, txs);
      return fakeContext([esplora.handler], { btcWallets: [config.btcWallets[0]] }).ctx;
    };
    const connector = createHardwareWalletConnector(ONEKEY, { btcChunkSize: 1 });
    const pages = await collect(connector, run());
    expect(pages.map((page) => page.entries.map((entry) => entry.externalId))).toEqual([['k1'], ['k2', 'k3'], ['k4'], []]);
    // The address counts are stored only with the wallet's last chunk.
    const counts = { [A_ID]: { [a(0, 0)]: 2, [a(0, 1)]: 2 } };
    expect(pages.map((page) => page.cursor)).toEqual([
      { heights: { [A_ID]: 50 }, scanned: { [A_ID]: 50 }, btc: {} },
      { heights: { [A_ID]: 51 }, scanned: { [A_ID]: 51 }, btc: {} },
      { heights: { [A_ID]: 995 }, scanned: { [A_ID]: 995 }, btc: counts },
      { heights: { [A_ID]: 995 }, scanned: { [A_ID]: 995 }, btc: counts },
    ]);
    const resumed = await collect(connector, run(), { checkpoint: null, window: pages[0]!.window, cursor: pages[0]!.cursor });
    // The addresses have no counts yet (first window), so their txs are read again: k1 comes again with its id (stored once).
    expect(resumed.flatMap((page) => page.entries.map((entry) => entry.externalId))).toEqual(['k1', 'k2', 'k3', 'k4']);
    expect(resumed.at(-1)!.cursor).toEqual(pages.at(-1)!.cursor);
    expect(resumed.every((page) => page.window === pages[0]!.window)).toBe(true);
  });

  it('reports the balance without the txs that are not final yet', async () => {
    const { ctx, connector } = setup();
    expect(await connector.fetchBalances!(ctx)).toEqual([
      { accountExternalId: A_ID, asset: 'BTC', amount: '0', time: '2026-11-21T06:00:00.000Z', aligned: true, assetInfo: expect.objectContaining({ id: 'BTC' }) },
      { accountExternalId: B_ID, asset: 'BTC', amount: '0', time: '2026-11-21T06:00:00.000Z', aligned: true, assetInfo: expect.objectContaining({ id: 'BTC' }) },
    ]);
    const later = setup(1001);
    expect((await later.connector.fetchBalances!(later.ctx))[0]!.amount).toBe('0.0001');

    // A block arrives while the run reads the stats and txs (the tip is read before and after): not aligned.
    const esplora = new FakeEsplora(1000, story());
    const moving = fakeContext(
      [
        (url, init) => {
          if (url.pathname.includes('/txs/chain')) esplora.tip = 1001;
          return esplora.handler(url, init);
        },
      ],
      config,
    );
    expect((await createHardwareWalletConnector(ONEKEY).fetchBalances!(moving.ctx)).map((balance) => balance.aligned)).toEqual([false, false]);
  });

  it('uses a self-hosted Esplora when the deployment sets one', async () => {
    const esplora = new FakeEsplora(1000, [], 'https://mempool.space/esplora');
    const { ctx, calls } = fakeContext([esplora.handler], { btcWallets: [config.btcWallets[0]] });
    ctx.deployment.esploraUrl = 'https://mempool.space/esplora/';
    await collect(createHardwareWalletConnector(ONEKEY), ctx);
    expect(calls[0]!.toString()).toBe('https://mempool.space/esplora/blocks/tip/height');
  });
});

describe('Bitcoin incremental sync', () => {
  const run = async (connector: ReturnType<typeof createHardwareWalletConnector>, ctx: SyncContext, checkpoint: unknown) => {
    const start: FetchStart = { checkpoint, window: null, cursor: null };
    const balances = await connector.fetchBalances!(ctx, start);
    const pages = await collect(connector, ctx, start);
    return { balances, entries: pages.flatMap((page) => page.entries), checkpoint: pages.at(-1)!.checkpoint as WalletCheckpoint };
  };
  const txCalls = (calls: URL[]) => calls.filter((url) => url.pathname.includes('/txs/chain')).map((url) => url.pathname.split('/')[3]);
  it('finds a new payment to an old address and to a fresh address of the gap, with tx calls only for those', async () => {
    const first = setup(1000);
    const before = await run(first.connector, first.ctx, null);
    const txs: FakeBtcTx[] = [
      ...story(),
      // To a(0, 1), emptied by t4 long ago.
      { txid: 'n1', height: 1001, fee: 100, inputs: [{ address: EXT, value: 3000 }], outputs: [{ address: a(0, 1), value: 2900 }] },
      // To a(0, 9): never used, inside the gap of 20 after a(0, 2).
      { txid: 'n2', height: 1002, fee: 100, inputs: [{ address: EXT, value: 5000 }], outputs: [{ address: a(0, 9), value: 4900 }] },
    ];
    const later = setup(1010, txs);
    const after = await run(later.connector, later.ctx, before.checkpoint);
    expect(brief(after.entries)).toEqual([
      ['A', 't7', 'deposit', '0.0001'],
      ['A', 'n1', 'deposit', '0.000029'],
      ['A', 'n2', 'deposit', '0.000049'],
    ]);
    // t7 confirmed on a(0, 0), n1 on a(0, 1), n2 on the new a(0, 9); every other address answers its stats only.
    // A new address is read to its end (one empty page more).
    expect(txCalls(later.calls)).toEqual([a(0, 0), a(0, 1), a(0, 9), a(0, 9)]);
    expect(after.checkpoint.btc[A_ID]).toMatchObject({ [a(0, 0)]: 5, [a(0, 1)]: 3, [a(0, 9)]: 1 });
    // The balance is the sum of all stored entries.
    const all = [...before.entries, ...after.entries];
    expect(after.balances.find((balance) => balance.accountExternalId === A_ID)!.amount).toBe(total(all, A_ID).toFixed());

    // Nothing new: no tx call at all.
    const quiet = setup(1010, txs);
    const again = await run(quiet.connector, quiet.ctx, after.checkpoint);
    expect(again.entries).toEqual([]);
    expect(txCalls(quiet.calls)).toEqual([]);
    expect(again.checkpoint.btc).toEqual(after.checkpoint.btc);
  });

  it('upgrades a checkpoint of 1.0.8: reads each used address once, sends the same ids again, then only stats calls', async () => {
    const first = setup(1001);
    const clean = await run(first.connector, first.ctx, null);
    // A 1.0.8 checkpoint has heights only.
    const old = { time: clean.checkpoint.time, heights: clean.checkpoint.heights };
    const upgrade = setup(1001);
    const upgraded = await run(upgrade.connector, upgrade.ctx, old);
    // The same entries with the same ids: the runner stores them over the old rows, nothing is doubled.
    expect(brief(upgraded.entries)).toEqual(brief(clean.entries));
    expect(upgraded.checkpoint).toEqual(clean.checkpoint);
    expect(upgraded.balances).toEqual(clean.balances);
    const next = setup(1001);
    await run(next.connector, next.ctx, upgraded.checkpoint);
    expect(txCalls(next.calls)).toEqual([]);
  });

  it('a host one block behind loses nothing: the wallet ends at its stored height, not below', async () => {
    const first = setup(1000);
    const before = await run(first.connector, first.ctx, null);
    // A fresh address with a tx in block 995 (the stored height), read from a host whose tip is 999 (final 994).
    const lag: FakeBtcTx = { txid: 'lag', height: 995, fee: 100, inputs: [{ address: EXT, value: 2000 }], outputs: [{ address: a(0, 7), value: 1900 }] };
    const behind = setup(999, [...story(), lag]);
    const after = await run(behind.connector, behind.ctx, before.checkpoint);
    expect(brief(after.entries)).toEqual([['A', 'lag', 'deposit', '0.000019']]);
    expect(after.checkpoint.heights[A_ID]).toBe(995);
    expect(after.checkpoint.btc[A_ID]![a(0, 7)]).toBe(1);
    expect(after.balances.find((balance) => balance.accountExternalId === A_ID)!.amount).toBe(total([...before.entries, ...after.entries], A_ID).toFixed());
  });

  it('a window interrupted after some pages resumes there: nothing lost, nothing new sent twice', async () => {
    const txs: FakeBtcTx[] = [
      { txid: 'k1', height: 50, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 0), value: 900 }] },
      { txid: 'k2', height: 51, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 0), value: 900 }] },
    ];
    const one = { btcWallets: [config.btcWallets[0]] };
    const context = (list: FakeBtcTx[], tip = 1000) => fakeContext([new FakeEsplora(tip, list).handler], one).ctx;
    const connector = createHardwareWalletConnector(ONEKEY, { btcChunkSize: 1 });
    const checkpoint = (await collect(connector, context(txs))).at(-1)!.checkpoint as WalletCheckpoint;

    const more: FakeBtcTx[] = [
      ...txs,
      { txid: 'm1', height: 1600, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 0), value: 900 }] },
      { txid: 'm2', height: 1601, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 1), value: 900 }] },
      { txid: 'm3', height: 1602, fee: 100, inputs: [{ address: EXT, value: 1000 }], outputs: [{ address: a(0, 0), value: 900 }] },
    ];
    // The run stops after its first page (crash or restart); the runner has stored that page with its cursor.
    const interrupted: EntryPage[] = [];
    for await (const page of connector.fetchEntries!(context(more, 2000), { checkpoint, window: null, cursor: null })) {
      interrupted.push(page);
      break;
    }
    expect(interrupted.flatMap((page) => page.entries.map((entry) => entry.externalId))).toEqual(['m1']);
    const resumed = await collect(connector, context(more, 2000), { checkpoint, window: interrupted[0]!.window, cursor: interrupted[0]!.cursor });
    // a(0, 0) is known: read above the stored page only. a(0, 1) is new: read fully (its only tx is m2).
    expect(resumed.flatMap((page) => page.entries.map((entry) => entry.externalId))).toEqual(['m2', 'm3']);
    expect(resumed.at(-1)!.checkpoint).toMatchObject({ heights: { [A_ID]: 1995 }, btc: { [A_ID]: { [a(0, 0)]: 4, [a(0, 1)]: 1 } } });
  });
});

describe('Bitcoin data service', () => {
  const BLOCKSTREAM = 'https://blockstream.info/api';
  const refuse = (headers: Record<string, string> = {}) => new Response('Too Many Requests', { status: 429, headers });

  /** mempool.space answers `served` calls and then refuses; blockstream.info answers when `fallback` is true. */
  function hosts(options: { served: number; fallback: boolean; headers?: Record<string, string>; drop?: boolean }) {
    const mempool = new FakeEsplora(1000, story());
    const blockstream = new FakeEsplora(1000, story(), BLOCKSTREAM);
    let served = 0;
    const sleeps: number[] = [];
    const test = fakeContext(
      [
        (url, init) => {
          if (url.host === 'mempool.space') {
            if (served++ < options.served) return mempool.handler(url, init);
            if (options.drop) throw new TypeError('fetch failed');
            return refuse(options.headers);
          }
          if (options.fallback) return blockstream.handler(url, init);
          if (options.drop) throw new TypeError('fetch failed');
          return refuse(options.headers);
        },
      ],
      config,
    );
    const connector = createHardwareWalletConnector(ONEKEY, { sleep: async (ms) => void sleeps.push(ms) });
    return { ...test, connector, sleeps };
  }
  const hostsOf = (calls: URL[]) => calls.map((url) => url.host);

  it('switches to blockstream.info for the rest of the run when mempool.space answers 429', async () => {
    const { ctx, connector, calls, sleeps, warnings } = hosts({ served: 10, fallback: true, headers: { 'retry-after': '120' } });
    const balances = await connector.fetchBalances!(ctx);
    const entries = (await collect(connector, ctx)).flatMap((page) => page.entries);
    const normal = setup();
    expect(brief(entries)).toEqual(brief((await collect(normal.connector, normal.ctx)).flatMap((page) => page.entries)));
    expect(balances).toEqual(await normal.connector.fetchBalances!(normal.ctx));
    // 10 answers and one refusal from mempool.space, everything after from blockstream.info, no wait.
    expect(hostsOf(calls).slice(0, 11)).toEqual(Array(11).fill('mempool.space'));
    expect(new Set(hostsOf(calls).slice(11))).toEqual(new Set(['blockstream.info']));
    expect(sleeps).toEqual([]);
    expect(warnings).toEqual(['Bitcoin data service refused']);
  });

  it('when every host refuses: rests 60 s without Retry-After, waits once, then stops calmly after 3 refusals', async () => {
    const { ctx, connector, calls, sleeps } = hosts({ served: 5, fallback: false });
    const error = await connector.fetchBalances!(ctx).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RetryLaterError);
    expect((error as RetryLaterError).message).toBe('The Bitcoin data service is rate-limiting requests.');
    // ctx.now() is 06:00; the scheduler tries again 30 min later at the earliest.
    expect((error as RetryLaterError).retryAt.toISOString()).toBe('2026-11-21T06:30:00.000Z');
    expect(sleeps).toEqual([REST_MS]);
    expect(calls).toHaveLength(5 + MAX_REFUSALS);
    // fetchEntries of the same run asks nobody again.
    await expect(collect(connector, ctx)).rejects.toBe(error);
    expect(calls).toHaveLength(5 + MAX_REFUSALS);
  });

  it('honors a long Retry-After: no wait inside the run, the retry time is the one the host asked for', async () => {
    const { ctx, connector, calls, sleeps } = hosts({ served: 0, fallback: false, headers: { 'retry-after': '3600' } });
    const error = (await connector.fetchBalances!(ctx).catch((caught: unknown) => caught)) as RetryLaterError;
    expect(error.retryAt.toISOString()).toBe('2026-11-21T07:00:00.000Z');
    expect(sleeps).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('a Retry-After of 0 still rests 60 s: never a quick loop of refused calls', async () => {
    const { ctx, connector, calls, sleeps } = hosts({ served: 0, fallback: false, headers: { 'retry-after': '0' } });
    await expect(connector.fetchBalances!(ctx)).rejects.toBeInstanceOf(RetryLaterError);
    expect(calls).toHaveLength(MAX_REFUSALS);
    expect(sleeps).toEqual([REST_MS]);
  });

  it('a host that drops connections counts as refusing: "not answering"', async () => {
    const { ctx, connector } = hosts({ served: 3, fallback: false, drop: true });
    await expect(connector.fetchBalances!(ctx)).rejects.toThrow('The Bitcoin data service is not answering.');
  });

  it('a self-hosted Esplora is the only host, also when it refuses', async () => {
    const esplora = new FakeEsplora(1000, [], 'https://mempool.space/esplora');
    let served = 0;
    const { ctx, calls } = fakeContext([(url, init) => (served++ < 3 ? esplora.handler(url, init) : new Response('busy', { status: 503 }))], {
      btcWallets: [config.btcWallets[0]],
    });
    ctx.deployment.esploraUrl = 'https://mempool.space/esplora/';
    await expect(createHardwareWalletConnector(ONEKEY, { sleep: async () => {} }).fetchBalances!(ctx)).rejects.toThrow('not answering');
    expect(new Set(calls.map((url) => url.pathname.split('/')[1]))).toEqual(new Set(['esplora']));
    expect(calls).toHaveLength(3 + MAX_REFUSALS);
  });
});
