// Test helper: an in-memory Revolut X API behind the real RateLimitedHttp (fake fetch and fake clock).
// It verifies every signature with the test key, so the tests also prove what is signed. Not used by the app.
import { generateKeyPairSync, verify } from 'node:crypto';
import Big from 'big.js';
import type { Logger, RawEntry, SyncContext } from '@wealthview/shared';
import { createHttp } from '../../http/index';
import { fakeClock } from '../../http/testing';
import type { Transaction } from './mapping';

interface ApiCall {
  path: string;
  query: Record<string, string>;
  time: number;
}

interface FakeApiOptions {
  now: string;
  /** Details responses; the list returns them without the detail-only fields. */
  transactions?: Transaction[];
  /** Transactions per list page. Default 2. */
  pageSize?: number;
  balances?: unknown;
  /** Answers given before the normal answer, in order (e.g. a 429). */
  queued?: Response[];
}

const DETAIL_ONLY = ['crypto_transaction_hash', 'network', 'order_id', 'description'] as const;

/** The list endpoint hides fees and on-chain data; like the spec's examples, its source amount excludes the fee. */
function listItem(tx: Transaction): Transaction {
  const item: Record<string, unknown> = { ...tx };
  for (const key of DETAIL_ONLY) delete item[key];
  for (const side of ['source', 'destination'] as const) {
    const leg = tx[side];
    if (!leg) continue;
    const ownFee = side === 'source' && leg.fee !== undefined && (leg.fee_currency ?? leg.currency) === leg.currency;
    const amount = ownFee ? new Big(leg.amount).minus(leg.fee!).toFixed() : leg.amount;
    item[side] = { amount, currency: leg.currency, account: { type: leg.account?.type } };
  }
  return item as unknown as Transaction;
}

/** Cursor text with characters that need URL encoding, so pass-through is really tested. */
function encodeCursor(offset: number): string {
  return Buffer.from(`offset=${offset};id=+/x`).toString('base64');
}

function decodeCursor(cursor: string): number {
  const match = /^offset=(\d+);id=\+\/x$/.exec(Buffer.from(cursor, 'base64').toString());
  if (!match) throw new Error(`Cursor changed on the way: ${cursor}`);
  return Number(match[1]);
}

export function createFakeApi(options: FakeApiOptions) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const state = {
    transactions: structuredClone(options.transactions ?? []),
    calls: [] as ApiCall[],
    signatureFailures: 0,
    queued: [...(options.queued ?? [])],
  };
  const clock = fakeClock(Date.parse(options.now));

  function handle(url: URL, init: RequestInit): Response {
    const headers = new Headers(init.headers);
    const message = `${headers.get('x-revx-timestamp')}${init.method ?? 'GET'}${url.pathname}${url.search.slice(1)}`;
    const signature = headers.get('x-revx-signature') ?? '';
    if (headers.get('x-revx-api-key') !== 'test-api-key' || !verify(null, Buffer.from(message), publicKey, Buffer.from(signature, 'base64'))) {
      state.signatureFailures++;
      return Response.json({ message: 'Unauthorized' }, { status: 401 });
    }
    state.calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), time: clock.now() });
    const queued = state.queued.shift();
    if (queued) return queued;
    if (url.pathname === '/api/1.0/balances') return Response.json(options.balances ?? []);
    if (url.pathname === '/api/1.0/transactions') {
      const from = Number(url.searchParams.get('start_date'));
      const to = Number(url.searchParams.get('end_date'));
      if (!(to - from <= 30 * 24 * 60 * 60 * 1000)) return Response.json({ message: 'Range above 30 days' }, { status: 400 });
      const cursor = url.searchParams.get('cursor');
      const offset = cursor ? decodeCursor(cursor) : 0;
      const matching = state.transactions
        .filter((tx) => tx.created_date >= from && tx.created_date <= to)
        .sort((a, b) => a.created_date - b.created_date);
      const pageSize = options.pageSize ?? 2;
      const page = matching.slice(offset, offset + pageSize);
      const more = offset + pageSize < matching.length;
      return Response.json({ data: page.map(listItem), metadata: { timestamp: clock.now(), next_cursor: more ? encodeCursor(offset + pageSize) : '' } });
    }
    const detail = /^\/api\/1\.0\/transactions\/([^/]+)$/.exec(url.pathname);
    if (detail) {
      const tx = state.transactions.find((item) => item.id === decodeURIComponent(detail[1]!));
      return tx ? Response.json(tx) : Response.json({ message: 'Not found' }, { status: 404 });
    }
    return Response.json({ message: 'Unknown path' }, { status: 404 });
  }

  const http = createHttp({
    allowedHosts: ['revx.revolut.com'],
    clock,
    baseDelayMs: 1,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => handle(new URL(String(input)), init ?? {})) as typeof fetch,
  });

  /** Entries stored so far, keyed like the entry table; backs isKnown like the sync runner does. */
  const stored = new Map<string, RawEntry>();
  const warnings: string[] = [];
  const log: Logger = { debug: () => undefined, info: () => undefined, warn: (message) => warnings.push(message), error: () => undefined };

  const ctx: SyncContext = {
    config: {},
    deployment: { esploraUrl: null },
    secrets: { apiKey: 'test-api-key', privateKey: pem },
    http,
    now: () => new Date(clock.now()),
    log,
    signal: new AbortController().signal,
    isKnown: (account, externalId) => stored.has(`${account}\u0000${externalId}`),
    knownIds: (account, prefix) => [...stored.values()].filter((entry) => entry.accountExternalId === account && entry.externalId.startsWith(prefix)).map((entry) => entry.externalId).sort(),
    bookingsWith: () => [],
  };

  return {
    ctx,
    state,
    sleeps: clock.sleeps,
    warnings,
    stored,
    setNow: clock.set,
    /** Stores entries like the runner (upsert on account + externalId). */
    store(entries: RawEntry[]) {
      for (const entry of entries) stored.set(`${entry.accountExternalId}\u0000${entry.externalId}`, entry);
    },
    detailCalls: () => state.calls.filter((call) => /^\/api\/1\.0\/transactions\/./.test(call.path)).map((call) => call.path.split('/').pop()!),
    listCalls: () => state.calls.filter((call) => call.path === '/api/1.0/transactions'),
  };
}
