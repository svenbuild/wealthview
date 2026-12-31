// Test fakes: an Esplora server and Etherscan/Blockscout explorers that answer from a list of txs in the shape the
// real APIs use, behind the real RateLimitedHttp (allowlist, limiter) with an instant clock. No network.
import { HDKey } from '@scure/bip32';
import type { SyncContext } from '@wealthview/shared';
import { DEFAULT_ALLOWED_HOSTS } from '../../../config';
import { createHttp } from '../../../http/index';
import type { ExplorerRow } from '../evm/explorer';

type Handler = (url: URL, init: RequestInit) => Response | null;

interface TestContext {
  ctx: SyncContext;
  /** Every requested URL. */
  calls: URL[];
  warnings: string[];
}

export function fakeContext(handlers: Handler[], config: Record<string, unknown>, extra: Partial<SyncContext> = {}): TestContext {
  const calls: URL[] = [];
  const warnings: string[] = [];
  let now = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    for (const handler of handlers) {
      const response = handler(url, init ?? {});
      if (response) return response;
    }
    return new Response('not found', { status: 404 });
  }) as typeof globalThis.fetch;
  const http = createHttp({
    allowedHosts: DEFAULT_ALLOWED_HOSTS,
    fetch,
    clock: { now: () => now, sleep: async (ms) => void (now += ms) },
  });
  const log = { debug() {}, info() {}, warn: (message: string) => void warnings.push(message), error() {} };
  const ctx: SyncContext = {
    config,
    deployment: { esploraUrl: null },
    secrets: { etherscanApiKey: 'test-etherscan-key', blockscoutApiKey: 'test-blockscout-key' },
    http,
    now: () => new Date('2026-11-21T06:00:00.000Z'),
    log,
    signal: new AbortController().signal,
    isKnown: () => false,
    knownIds: () => [],
    bookingsWith: () => [],
    ...extra,
  };
  return { ctx, calls, warnings };
}

/** The BIP84 test vector's account key (mnemonic "abandon abandon ... about") and a test address. */
export const ZPUB = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
export const ME = '0x8ba1f109551bd432803012645ac136ddd64dba72';

/** The same key with other version bytes, the way some wallet apps show every Bitcoin account key: always "xpub". */
export function asXpub(key: string, version: number): string {
  const hdkey = HDKey.fromExtendedKey(key, { public: version, private: version + 1 });
  return new HDKey({
    versions: { public: 0x0488b21e, private: 0x0488ade4 },
    depth: hdkey.depth,
    index: hdkey.index,
    parentFingerprint: hdkey.parentFingerprint,
    chainCode: hdkey.chainCode!,
    publicKey: hdkey.publicKey!,
  }).publicExtendedKey;
}

// ---- Esplora ----

export interface FakeBtcTx {
  txid: string;
  /** null = in the mempool. */
  height: number | null;
  fee: number;
  inputs: { address: string; value: number }[];
  outputs: { address: string; value: number }[];
}

const BLOCK_TIME_0 = 1_700_000_000;

/** A tx in the Esplora format (GET /tx/:txid), with the fields the real API sends. */
export function esploraTx(tx: FakeBtcTx) {
  const output = (item: { address: string; value: number }) => ({
    scriptpubkey: '0014' + '00'.repeat(20),
    scriptpubkey_asm: 'OP_0 OP_PUSHBYTES_20 ' + '00'.repeat(20),
    scriptpubkey_type: 'v0_p2wpkh',
    scriptpubkey_address: item.address,
    value: item.value,
  });
  return {
    txid: tx.txid,
    version: 2,
    locktime: 0,
    vin: tx.inputs.map((input, index) => ({
      txid: 'ab'.repeat(32),
      vout: index,
      prevout: output(input),
      scriptsig: '',
      scriptsig_asm: '',
      witness: ['30440220' + '11'.repeat(32), '02' + '22'.repeat(32)],
      is_coinbase: false,
      sequence: 4294967293,
    })),
    vout: tx.outputs.map(output),
    size: 222,
    weight: 561,
    fee: tx.fee,
    status:
      tx.height === null
        ? { confirmed: false }
        : { confirmed: true, block_height: tx.height, block_hash: '00'.repeat(32), block_time: BLOCK_TIME_0 + tx.height * 600 },
  };
}

export function blockTimeIso(height: number): string {
  return new Date((BLOCK_TIME_0 + height * 600) * 1000).toISOString();
}

export class FakeEsplora {
  constructor(
    public tip: number,
    public txs: FakeBtcTx[],
    private readonly base = 'https://mempool.space/api',
    private readonly pageSize = 25,
  ) {}

  private touching(address: string, confirmed: boolean): FakeBtcTx[] {
    return this.txs.filter(
      (tx) => (tx.height !== null) === confirmed && [...tx.inputs, ...tx.outputs].some((item) => item.address === address),
    );
  }

  private stats(address: string, confirmed: boolean) {
    const txs = this.touching(address, confirmed);
    const sum = (items: { address: string; value: number }[]) => items.filter((item) => item.address === address).reduce((total, item) => total + item.value, 0);
    return {
      tx_count: txs.length,
      funded_txo_count: txs.reduce((n, tx) => n + tx.outputs.filter((item) => item.address === address).length, 0),
      funded_txo_sum: txs.reduce((total, tx) => total + sum(tx.outputs), 0),
      spent_txo_count: txs.reduce((n, tx) => n + tx.inputs.filter((item) => item.address === address).length, 0),
      spent_txo_sum: txs.reduce((total, tx) => total + sum(tx.inputs), 0),
    };
  }

  handler: Handler = (url) => {
    const href = `${url.origin}${url.pathname}`;
    if (!href.startsWith(this.base)) return null;
    const path = href.slice(this.base.length);
    if (path === '/blocks/tip/height') return new Response(String(this.tip), { status: 200, headers: { 'content-type': 'text/plain' } });
    const chain = /^\/address\/([^/]+)\/txs\/chain(?:\/([0-9a-z]+))?$/.exec(path);
    if (chain) {
      // Newest first; stable order inside a block (later in the list = newer).
      const txs = this.touching(chain[1]!, true)
        .map((tx, index) => ({ tx, index }))
        .sort((a, b) => b.tx.height! - a.tx.height! || b.index - a.index)
        .map((item) => item.tx);
      const start = chain[2] ? txs.findIndex((tx) => tx.txid === chain[2]) + 1 : 0;
      return Response.json(txs.slice(start, start + this.pageSize).map(esploraTx));
    }
    const address = /^\/address\/([^/]+)$/.exec(path);
    if (address) return Response.json({ address: address[1], chain_stats: this.stats(address[1]!, true), mempool_stats: this.stats(address[1]!, false) });
    return null;
  };
}

// ---- Etherscan / Blockscout ----

export interface FakeChain {
  tip: number;
  txlist: ExplorerRow[];
  txlistinternal: ExplorerRow[];
  tokentx: ExplorerRow[];
  balance?: string;
  tokenBalances?: Record<string, string>;
  /** Contracts whose balanceOf reverts. */
  revertingTokens?: string[];
  receipts?: Record<string, Record<string, unknown>>;
}

export class FakeExplorer {
  chains = new Map<number, FakeChain>();
  /** Answers this many calls with Etherscan's HTTP 200 rate-limit error first. */
  rateLimited = 0;
  /** When set, every account-module call gets this answer. */
  answerOverride: unknown = null;

  chain(id: number, state: Partial<FakeChain> = {}): FakeChain {
    const chain: FakeChain = { tip: 1000, txlist: [], txlistinternal: [], tokentx: [], ...state };
    this.chains.set(id, chain);
    return chain;
  }

  private answer(chain: FakeChain, query: URLSearchParams): Response {
    const action = query.get('action')!;
    const address = query.get('address')?.toLowerCase();
    if (action === 'eth_blockNumber' || action === 'eth_block_number') return Response.json({ jsonrpc: '2.0', id: 83, result: `0x${chain.tip.toString(16)}` });
    if (action === 'eth_getTransactionReceipt') return Response.json({ jsonrpc: '2.0', id: 1, result: chain.receipts?.[query.get('txhash')!] ?? null });
    if (action === 'balance') return Response.json({ status: '1', message: 'OK', result: chain.balance ?? '0' });
    if (action === 'tokenbalance' && chain.revertingTokens?.includes(query.get('contractaddress')!)) return Response.json({ status: '0', message: 'NOTOK', result: 'execution reverted' });
    if (action === 'tokenbalance') return Response.json({ status: '1', message: 'OK', result: chain.tokenBalances?.[query.get('contractaddress')!] ?? '0' });
    const rows = chain[action as 'txlist' | 'txlistinternal' | 'tokentx'];
    if (!rows) return Response.json({ status: '0', message: 'NOTOK', result: 'Error! Invalid action' });
    const start = Number(query.get('startblock') ?? 0);
    const end = Number(query.get('endblock') ?? Number.MAX_SAFE_INTEGER);
    let matching = rows.filter(
      (row) => (row.from.toLowerCase() === address || (row.to ?? '').toLowerCase() === address) && Number(row.blockNumber) >= start && Number(row.blockNumber) <= end,
    );
    matching = matching.map((row, index) => ({ row, index })).sort((a, b) => Number(a.row.blockNumber) - Number(b.row.blockNumber) || a.index - b.index).map((item) => item.row);
    const page = matching.slice(0, Number(query.get('offset') ?? 10000));
    if (page.length === 0) return Response.json({ status: '0', message: 'No transactions found', result: [] });
    return Response.json({ status: '1', message: 'OK', result: page });
  }

  handler: Handler = (url, init) => {
    const etherscan = url.host === 'api.etherscan.io' && url.pathname === '/v2/api';
    const blockscout = url.host === 'api.blockscout.com' && url.pathname === '/v2/api';
    const rpc = url.host === 'api.blockscout.com' ? /^\/(\d+)\/json-rpc$/.exec(url.pathname) : null;
    if (!etherscan && !blockscout && !rpc) return null;
    const key = url.searchParams.get('apikey');
    if (!key) return Response.json({ status: '0', message: 'NOTOK', result: 'Missing/Invalid API Key' });
    if (this.rateLimited > 0) {
      this.rateLimited--;
      return Response.json({ status: '0', message: 'NOTOK', result: 'Max rate limit reached, please use API Key for higher rate limit' });
    }
    if (rpc) {
      const chain = this.chains.get(Number(rpc[1]));
      const body = JSON.parse(String(init.body)) as { method: string; params: string[]; id: number };
      if (!chain || body.method !== 'eth_getTransactionReceipt') return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
      return Response.json({ jsonrpc: '2.0', id: body.id, result: chain.receipts?.[body.params[0]!] ?? null });
    }
    if (this.answerOverride && url.searchParams.get('module') === 'account') return Response.json(this.answerOverride);
    const chainId = Number(url.searchParams.get(etherscan ? 'chainid' : 'chain_id'));
    const chain = this.chains.get(chainId);
    if (!chain) return Response.json({ status: '0', message: 'NOTOK', result: 'Free API access is not supported for this chain.' });
    return this.answer(chain, url.searchParams);
  };
}

/** A txlist row with every field Etherscan V2 sends. */
export function txRow(fields: { block: number; hash: string; from: string; to: string; value?: string; gasUsed?: string; gasPrice?: string; isError?: string }) {
  return {
    blockNumber: String(fields.block),
    blockHash: '0x' + 'bb'.repeat(32),
    timeStamp: String(1_700_000_000 + fields.block * 12),
    hash: fields.hash,
    nonce: '1',
    transactionIndex: '3',
    from: fields.from,
    to: fields.to,
    value: fields.value ?? '0',
    gas: '60000',
    gasPrice: fields.gasPrice ?? '20000000000',
    input: '0x',
    methodId: '0x',
    functionName: '',
    contractAddress: '',
    cumulativeGasUsed: '1200000',
    txreceipt_status: fields.isError === '1' ? '0' : '1',
    gasUsed: fields.gasUsed ?? '21000',
    confirmations: '100',
    isError: fields.isError ?? '0',
  };
}

/** A txlistinternal row (Etherscan V2 fields). */
export function internalRow(fields: { block: number; hash: string; from: string; to: string; value: string; traceId: string; isError?: string }) {
  return {
    blockNumber: String(fields.block),
    timeStamp: String(1_700_000_000 + fields.block * 12),
    hash: fields.hash,
    from: fields.from,
    to: fields.to,
    value: fields.value,
    contractAddress: '',
    input: '',
    type: 'call',
    gas: '2300',
    gasUsed: '0',
    traceId: fields.traceId,
    isError: fields.isError ?? '0',
    errCode: '',
  };
}

/** A tokentx row (Etherscan V2 fields, incl. statusRep). */
export function tokenRow(fields: { block: number; hash: string; from: string; to: string; value: string; contract: string; symbol?: string; decimals?: string; statusRep?: string }) {
  return {
    blockNumber: String(fields.block),
    timeStamp: String(1_700_000_000 + fields.block * 12),
    hash: fields.hash,
    nonce: '1',
    blockHash: '0x' + 'bb'.repeat(32),
    from: fields.from,
    contractAddress: fields.contract,
    to: fields.to,
    value: fields.value,
    tokenName: fields.symbol ?? 'Token',
    tokenSymbol: fields.symbol ?? 'TKN',
    tokenDecimal: fields.decimals ?? '18',
    statusRep: fields.statusRep ?? '1',
    transactionIndex: '3',
    gas: '60000',
    gasPrice: '20000000000',
    gasUsed: '50000',
    cumulativeGasUsed: '1200000',
    input: 'deprecated',
    methodId: '0xa9059cbb',
    functionName: 'transfer(address,uint256)',
    confirmations: '100',
  };
}
