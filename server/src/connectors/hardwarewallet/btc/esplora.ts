// Esplora client (DESIGN.md 3.3): mempool.space with blockstream.info as fallback, or a self-hosted Esplora/mempool.
// One client per sync run. Public hosts are asked slowly; a host that refuses (429, 5xx, no answer) rests and the
// next host takes over for the rest of the run. When every host refuses, the run stops with RetryLaterError.
import { RetryLaterError, type SyncContext } from '@wealthview/shared';
import { BlockedHostError, HttpError, retryAfterMs } from '../../../http/index';
import { perSync } from '../../common';
import type { Sleep } from '../chain';

/** Public hosts with the same Esplora API, in order of preference. */
const PUBLIC_ESPLORA_URLS = ['https://mempool.space/api', 'https://blockstream.info/api'];

/**
 * Neither host publishes numbers (DESIGN.md 2.7). mempool.space began to refuse an IP that asks often at
 * one per second, so public hosts get one request every 3 seconds. A self-hosted server may go faster.
 */
const PUBLIC_LIMIT = { capacity: 1, refillPerSec: 1 / 3 };
const SELF_HOSTED_LIMIT = { capacity: 10, refillPerSec: 10 };
/** Shortest rest of a host that refused; a longer Retry-After is honored. */
export const REST_MS = 60_000;
/** A run stopped by refusing hosts is not tried again by the scheduler before this. */
const RETRY_LATER_MS = 30 * 60_000;
/** Longest wait inside a run for a resting host; a longer rest stops the run. */
const MAX_WAIT_MS = 2 * 60_000;
/** Refused requests per run (all hosts together) before the run stops. */
export const MAX_REFUSALS = 3;

interface AddressStats {
  tx_count: number;
  funded_txo_sum: number;
  spent_txo_sum: number;
}

export interface AddressInfo {
  chain_stats: AddressStats;
  mempool_stats: AddressStats;
}

interface TxOutput {
  scriptpubkey_address?: string;
  value: number;
}

export interface EsploraTx {
  txid: string;
  fee: number;
  vin: { is_coinbase?: boolean; prevout: TxOutput | null }[];
  vout: TxOutput[];
  status: { confirmed: boolean; block_height?: number; block_time?: number };
}

export interface Esplora {
  tipHeight(): Promise<number>;
  address(address: string): Promise<AddressInfo>;
  /** Confirmed txs of an address, newest first, 25 per page; the next page starts after `afterTxid`. */
  confirmedTxs(address: string, afterTxid?: string): Promise<EsploraTx[]>;
}

interface Host {
  base: string;
  /** Epoch ms until which the host is not asked (0: ready). */
  restUntil: number;
}

function createEsplora(ctx: SyncContext, sleep: Sleep): Esplora {
  const selfHosted = ctx.deployment.esploraUrl;
  const hosts: Host[] = (selfHosted ? [selfHosted] : PUBLIC_ESPLORA_URLS).map((url) => ({ base: url.replace(/\/+$/, ''), restUntil: 0 }));
  for (const host of hosts) ctx.http.configure(new URL(host.base).host, selfHosted ? SELF_HOSTED_LIMIT : PUBLIC_LIMIT);
  let current = 0;
  let refusals = 0;
  let rateLimited = false;
  /** Once the run stopped, every later call fails the same way without asking a host. */
  let stopped: RetryLaterError | null = null;

  function stop(): never {
    const now = ctx.now().getTime();
    const ready = Math.min(...hosts.map((host) => host.restUntil));
    const message = rateLimited ? 'The Bitcoin data service is rate-limiting requests.' : 'The Bitcoin data service is not answering.';
    stopped = new RetryLaterError(message, new Date(Math.max(ready, now + RETRY_LATER_MS)));
    throw stopped;
  }

  /** The host to ask next: the current one, else the next ready one, else a short wait for the first to be ready. */
  async function pick(): Promise<Host> {
    if (stopped) throw stopped;
    if (refusals >= MAX_REFUSALS) stop();
    const now = ctx.now().getTime();
    for (let step = 0; step < hosts.length; step++) {
      const index = (current + step) % hosts.length;
      if (hosts[index]!.restUntil <= now) {
        current = index;
        return hosts[index]!;
      }
    }
    const next = hosts.reduce((best, host) => (host.restUntil < best.restUntil ? host : best));
    const wait = next.restUntil - now;
    if (wait > MAX_WAIT_MS) stop();
    ctx.log.info('Bitcoin data service resting', { host: new URL(next.base).host, waitMs: wait });
    await sleep(wait, ctx.signal);
    next.restUntil = 0;
    current = hosts.indexOf(next);
    return next;
  }

  /** GET with host fallback. Returns the first answer that is neither 429 nor 5xx. */
  async function get(path: string): Promise<{ url: string; status: number; ok: boolean; text: string }> {
    for (;;) {
      const host = await pick();
      const url = `${host.base}${path}`;
      let response: Response | null = null;
      let problem: string;
      try {
        // No quick retries of the shared client: a refusal is handled here, with a long rest or another host.
        response = await ctx.http.request(url, { signal: ctx.signal, maxRetries: 0 });
        if (response.status !== 429 && response.status < 500) return { url, status: response.status, ok: response.ok, text: await response.text() };
        problem = `HTTP ${response.status}`;
      } catch (error) {
        if (ctx.signal.aborted || error instanceof BlockedHostError) throw error;
        problem = String(error);
      }
      // A body that broke off while it was read cannot be cancelled again.
      await response?.body?.cancel().catch(() => undefined);
      refusals++;
      if (response?.status === 429) rateLimited = true;
      const rest = Math.max(REST_MS, (response && retryAfterMs(response, ctx.now().getTime())) ?? 0);
      host.restUntil = ctx.now().getTime() + rest;
      current = (hosts.indexOf(host) + 1) % hosts.length;
      ctx.log.warn('Bitcoin data service refused', { host: new URL(host.base).host, problem, restMs: rest, refusals });
    }
  }

  async function json<T>(path: string): Promise<T> {
    const answer = await get(path);
    if (!answer.ok) throw new HttpError(answer.status, answer.url);
    return JSON.parse(answer.text) as T;
  }

  return {
    async tipHeight() {
      const answer = await get('/blocks/tip/height');
      const text = answer.text.trim();
      if (!answer.ok || !/^\d+$/.test(text)) throw new Error(`Esplora tip height failed (HTTP ${answer.status})`);
      return Number(text);
    },
    address: (address) => json<AddressInfo>(`/address/${address}`),
    confirmedTxs: (address, afterTxid) => json<EsploraTx[]>(`/address/${address}/txs/chain${afterTxid ? `/${afterTxid}` : ''}`),
  };
}

/** The client of a sync run: fetchBalances and fetchEntries get the same context, so they share hosts and refusals. */
export const esploraFor = perSync(createEsplora);
