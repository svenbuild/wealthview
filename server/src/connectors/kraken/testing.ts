// Test helpers: a fake Kraken private API with Kraken's rate counter, a fake clock and a SyncContext. Tests only.
import type { Logger, SyncContext } from '@wealthview/shared';
import { createHttp } from '../../http/index';
import { fakeClock } from '../../http/testing';
import type { LedgerRow } from './ledger';

export interface KrakenCall {
  method: string;
  params: URLSearchParams;
  headers: Record<string, string>;
  time: number;
}

type Handler = (call: KrakenCall) => unknown;

export interface FakeKrakenOptions {
  /** Ledger rows served by `Ledgers` (newest first, `pageSize` per call, start exclusive, end inclusive). */
  ledger?: Record<string, LedgerRow>;
  pageSize?: number;
  /** Payloads per method (whole JSON envelope), or a handler for full control. Checked before the built-in Ledgers. */
  methods?: Record<string, unknown | Handler>;
  /** Real milliseconds the network takes for the n-th request before it reaches Kraken (lets requests overtake). */
  latencyMs?: (n: number) => number;
}

/** Kraken Starter counter: max 15, decay 0.33/s, Ledgers/TradesHistory +4 (the support page value), others +1. */
const COUNTER = { max: 15, decayPerSec: 0.33, historyCost: 4 };

const SECRET = Buffer.from('test secret for the fake kraken api, not a real key').toString('base64');
export const TEST_SECRETS = { apiKey: 'testApiKey', apiSecret: SECRET };

/** A fake Kraken behind a real RateLimitedHttp with a fake clock. */
export function fakeKraken(options: FakeKrakenOptions = {}) {
  const clock = fakeClock(Date.parse('2026-11-21T06:00:00Z'));
  const calls: KrakenCall[] = [];
  /** Ledger ids served per Ledgers call. */
  const ledgerPages: string[][] = [];
  let level = 0;
  let levelTime = clock.now();
  let maxLevel = 0;
  let sent = 0;

  function ledgers(params: URLSearchParams): unknown {
    // Read on every call, so a test can add rows between two runs.
    const newestFirst = Object.entries(options.ledger ?? {}).sort(([idA, a], [idB, b]) => b.time - a.time || (idA < idB ? 1 : -1));
    const start = params.has('start') ? Number(params.get('start')) : -Infinity;
    const end = params.has('end') ? Number(params.get('end')) : Infinity;
    const rows = newestFirst.filter(([, row]) => row.time > start && row.time <= end);
    const offset = Number(params.get('cursor') ?? 0);
    const size = options.pageSize ?? 50;
    const page = rows.slice(offset, offset + size);
    ledgerPages.push(page.map(([id]) => id));
    const next = offset + size < rows.length ? String(offset + size) : null;
    return { error: [], result: { ledger: Object.fromEntries(page), count: null, cursor: next ? { next } : null } };
  }

  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = url.pathname.replace('/0/private/', '');
    const params = new URLSearchParams(String(init?.body ?? ''));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const latency = options.latencyMs?.(sent++) ?? 0;
    if (latency > 0) await new Promise((resolve) => setTimeout(resolve, latency));
    const call = { method, params, headers, time: clock.now() };
    calls.push(call);
    // Kraken's counter: decays over time, rises per call, refuses calls above the max.
    const now = clock.now();
    level = Math.max(0, level - ((now - levelTime) / 1000) * COUNTER.decayPerSec);
    levelTime = now;
    level += method === 'Ledgers' || method === 'TradesHistory' ? COUNTER.historyCost : 1;
    maxLevel = Math.max(maxLevel, level);
    if (level > COUNTER.max) return Response.json({ error: ['EAPI:Rate limit exceeded'] });
    const configured = options.methods?.[method];
    if (configured !== undefined) {
      const payload = typeof configured === 'function' ? (configured as Handler)(call) : configured;
      return Response.json(payload);
    }
    if (method === 'Ledgers') return Response.json(ledgers(params));
    return Response.json({ error: [`EGeneral:Unknown method ${method}`] });
  }) as typeof globalThis.fetch;

  const http = createHttp({ allowedHosts: ['api.kraken.com'], fetch, clock });
  const log: Logger = { debug() {}, info() {}, warn() {}, error() {} };

  function context(secrets: Record<string, string> = TEST_SECRETS, signal = new AbortController().signal): SyncContext {
    return {
      config: {},
      deployment: { esploraUrl: null },
      secrets,
      http,
      now: () => new Date(clock.now()),
      log,
      signal,
      isKnown: () => false,
      knownIds: () => [],
    bookingsWith: () => [],
    };
  }

  return {
    clock,
    calls,
    ledgerPages,
    http,
    context,
    /** Highest value Kraken's counter reached. */
    maxCounter: () => maxLevel,
    /** Connector options that share this fake's clock. */
    clientOptions: {
      nowMs: () => clock.now(),
      sleep: async (ms: number, signal: AbortSignal) => {
        signal.throwIfAborted();
        await clock.sleep(ms);
      },
    },
  };
}
