// RateLimitedHttp (DESIGN.md 2.6, 4): token bucket per host or named bucket, host allowlist,
// no redirects to other hosts, Retry-After and exponential backoff on 429/5xx, max 5 retries; a 429 or 418 with
// Retry-After rests the whole host until then.
import { setTimeout as sleepFor } from 'node:timers/promises';
import type { BucketLimit, HttpRequestInit, Logger, RateLimitedHttp } from '@wealthview/shared';
import { redactUrl } from '../secrets/redact';

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  // Node's abortable timer removes its abort listener when it ends, so a long-lived signal collects none.
  sleep: async (ms, signal) => {
    await sleepFor(ms, undefined, { signal });
  },
};

interface HttpOptions {
  /** Hosts (host or host:port) that may be called over https. */
  allowedHosts: string[];
  /** Self-hosted hosts that may also be called over plain http (e.g. an Esplora on the LAN). */
  plainHttpHosts?: string[];
  /** Why a host may not be asked now (the user switched it off); null: it may. Asked before every single call. */
  switchedOff?(host: string): string | null;
  fetch?: typeof fetch;
  clock?: Clock;
  log?: Logger;
  /** Limit of buckets nobody configured. Default 1 request/s. */
  defaultLimit?: BucketLimit;
  maxRetries?: number;
  /** First backoff delay; doubles per retry. */
  baseDelayMs?: number;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    /** The start of the answer: often why it was refused. */
    readonly body = '',
    /** How long the host asks to wait. */
    readonly retryAfter: number | null = null,
  ) {
    super(`HTTP ${status} from ${redactUrl(url)}`);
    this.name = 'HttpError';
  }
}

/** An answer that broke off, or is not in the form the host promises. */
export class BadAnswerError extends Error {
  constructor(readonly url: string, cause: unknown) {
    super(`Unreadable answer from ${redactUrl(url)}: ${String(cause)}`, { cause });
    this.name = 'BadAnswerError';
  }
}

export class BlockedHostError extends Error {
  constructor(url: string, reason: string) {
    super(`${reason}: ${redactUrl(url)}`);
    this.name = 'BlockedHostError';
  }
}

/** The user switched this service off. The message is for them. */
export class SwitchedOffError extends Error {}

/** Errors of requests their host never answered in any try; the errors stay as thrown. */
const unanswered = new WeakMap<object, number>();

/**
 * For the error of a request during which the host gave no HTTP answer at all, also not to anyone else (timeout,
 * connection lost, DNS), after every retry: how many answers the host had given before. Else null. Two such errors with
 * the same number: no answer in between either.
 */
export function answersBeforeSilence(error: unknown): number | null {
  return error instanceof Error ? (unanswered.get(error) ?? null) : null;
}

const DEFAULT_LIMIT: BucketLimit = { capacity: 1, refillPerSec: 1 };
const DEFAULT_TIMEOUT_MS = 30_000;
/** So much of a refusal is kept (HttpError.body). */
const MAX_REFUSAL = 2000;
/** Longer Retry-After values are not waited for; the response is returned instead. */
const MAX_RETRY_AFTER_MS = 5 * 60_000;
const MAX_REDIRECTS = 3;
/** The largest answers known have about 7 MB (all pairs of Binance). */
const MAX_BYTES = 32 * 1024 * 1024;

/** The same answer, but reading it fails after `limit` bytes. Counted unpacked: a few KB on the way can become gigabytes. */
function limited(response: Response, limit: number): Response {
  if (!response.body) return response;
  let size = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > limit) controller.error(new Error(`answer is larger than ${limit} bytes`));
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

class TokenBucket {
  private tokens: number;
  private last: number;
  private pausedUntil = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    readonly limit: BucketLimit,
    private readonly clock: Clock,
  ) {
    this.tokens = limit.capacity;
    this.last = clock.now();
  }

  /** Waits until `cost` tokens are available and takes them. Callers are served in order. */
  take(cost: number, signal?: AbortSignal): Promise<void> {
    if (cost > this.limit.capacity) return Promise.reject(new Error(`Request cost ${cost} is above the bucket capacity`));
    const turn = this.queue.then(() => this.waitFor(cost, signal));
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /** Blocks every caller of this bucket for `ms` (Retry-After). */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.clock.now() + ms);
  }

  private async waitFor(cost: number, signal?: AbortSignal): Promise<void> {
    for (;;) {
      const now = this.clock.now();
      if (now < this.pausedUntil) {
        await this.clock.sleep(this.pausedUntil - now, signal);
        continue;
      }
      this.tokens = Math.min(this.limit.capacity, this.tokens + ((now - this.last) / 1000) * this.limit.refillPerSec);
      this.last = now;
      if (this.tokens >= cost) {
        this.tokens -= cost;
        return;
      }
      await this.clock.sleep(Math.ceil(((cost - this.tokens) / this.limit.refillPerSec) * 1000), signal);
    }
  }
}

function sameLimit(a: BucketLimit, b: BucketLimit): boolean {
  return a.capacity === b.capacity && a.refillPerSec === b.refillPerSec && a.retryAfterUnit === b.retryAfterUnit;
}

/** Longest wait a host can ask for (Binance's longest IP ban); a larger Retry-After is taken as this. */
const MAX_HOST_PAUSE_MS = 3 * 24 * 60 * 60_000;

/** The wait a Retry-After header asks for in ms (a number in `unit`, or an HTTP date); null without a usable header. */
export function retryAfterMs(response: Response, now: number, unit: BucketLimit['retryAfterUnit'] = 'seconds'): number | null {
  const header = response.headers.get('retry-after');
  if (!header) return null;
  const value = Number(header);
  if (Number.isFinite(value)) return value < 0 ? null : Math.min(unit === 'milliseconds' ? value : value * 1000, MAX_HOST_PAUSE_MS);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.min(Math.max(0, date - now), MAX_HOST_PAUSE_MS);
}

export function createHttp(options: HttpOptions): RateLimitedHttp {
  const fetchImpl = options.fetch ?? fetch;
  const clock = options.clock ?? realClock;
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const httpsHosts = new Set(options.allowedHosts.map((host) => host.toLowerCase()));
  const plainHosts = new Set((options.plainHttpHosts ?? []).map((host) => host.toLowerCase()));
  const buckets = new Map<string, TokenBucket>();
  /** HTTP answers each host gave so far, whatever their status. */
  const answers = new Map<string, number>();
  const answersOf = (url: URL) => answers.get(url.host) ?? 0;

  function bucketFor(name: string): TokenBucket {
    let bucket = buckets.get(name);
    if (!bucket) {
      bucket = new TokenBucket(options.defaultLimit ?? DEFAULT_LIMIT, clock);
      buckets.set(name, bucket);
    }
    return bucket;
  }

  function checkUrl(url: URL, original: string): void {
    const host = url.host.toLowerCase();
    if (url.protocol === 'https:' && (httpsHosts.has(host) || plainHosts.has(host))) return;
    if (url.protocol === 'http:' && plainHosts.has(host)) return;
    throw new BlockedHostError(original, url.protocol === 'http:' && httpsHosts.has(host) ? 'Plain http not allowed' : 'Host not on the allowlist');
  }

  function checkOn(url: URL): void {
    const reason = options.switchedOff?.(url.host);
    if (reason) throw new SwitchedOffError(reason);
  }

  /** Milliseconds the host asks us to wait (Retry-After) or the backoff delay. */
  function retryDelay(response: Response, attempt: number, bucket: TokenBucket): number {
    return retryAfterMs(response, clock.now(), bucket.limit.retryAfterUnit) ?? baseDelayMs * 2 ** attempt;
  }

  /** One attempt: fetch, follow same-host redirects (each hop charged), refuse others. */
  async function attempt(url: URL, init: HttpRequestInit, bucket: TokenBucket): Promise<Response> {
    const prepared = init.prepare ? await init.prepare() : {};
    let current = url;
    let method = init.method ?? 'GET';
    let body = prepared.body ?? init.body;
    for (let redirects = 0; ; redirects++) {
      if (redirects > 0) await bucket.take(init.cost ?? 1, init.signal);
      // Again: it may have been switched off during a wait.
      checkOn(current);
      // The timeout covers one fetch, not the wait for a token.
      const timeout = AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const response = await fetchImpl(current, {
        method,
        headers: prepared.headers ?? init.headers,
        body,
        redirect: 'manual',
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      });
      answers.set(url.host, answersOf(url) + 1);
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location) return limited(response, init.maxBytes ?? MAX_BYTES);
      await response.body?.cancel(); // the redirect body is never read, also when the redirect is refused
      const next = URL.parse(location, current.toString());
      if (!next) throw new BlockedHostError(current.toString(), 'Malformed redirect refused');
      if (init.prepare) throw new BlockedHostError(next.toString(), 'Redirect of a signed request refused');
      const isKnown = next.protocol === 'https:' && (init.redirectHosts ?? []).includes(next.host);
      if (!isKnown && (next.host !== url.host || next.protocol !== url.protocol)) {
        throw new BlockedHostError(next.toString(), 'Redirect to another host refused');
      }
      if (redirects >= MAX_REDIRECTS) throw new BlockedHostError(next.toString(), 'Too many redirects');
      if (response.status === 303) {
        method = 'GET';
        body = undefined;
      }
      current = next;
    }
  }

  /** Until when each host asked for a pause (429 or 418 with Retry-After): its limits are often per IP, not per bucket. */
  const hostPauses = new Map<string, number>();

  /**
   * Waits out a host's pause, or answers locally with a 429 (Retry-After in the bucket's unit) instead of calling a
   * host that refused: another call during an IP ban only makes the ban longer (Binance). A long pause, or a caller
   * that handles refusals itself (maxRetries 0, e.g. to switch to another host), gets the local answer at once.
   * Checked again after every wait, so a pause that began meanwhile counts too. Null at once when the host is not
   * paused (no wait in between, so callers keep their order).
   */
  function waitForHost(url: URL, bucket: TokenBucket, init: HttpRequestInit): Promise<Response | null> | null {
    const left = () => (hostPauses.get(url.host) ?? 0) - clock.now();
    if (left() <= 0) return null;
    return (async () => {
      for (let wait = left(); wait > 0; wait = left()) {
        if (wait > MAX_RETRY_AFTER_MS || init.maxRetries === 0) {
          const retryAfter = bucket.limit.retryAfterUnit === 'milliseconds' ? wait : Math.ceil(wait / 1000);
          return new Response(null, { status: 429, headers: { 'retry-after': String(retryAfter) } });
        }
        await clock.sleep(wait, init.signal);
      }
      return null;
    })();
  }

  async function request(target: string, init: HttpRequestInit = {}): Promise<Response> {
    const url = new URL(target);
    checkUrl(url, target);
    checkOn(url);
    const bucket = bucketFor(init.bucket ?? url.host);
    const maxRetries = init.maxRetries ?? options.maxRetries ?? 5;
    const before = answersOf(url);
    for (let tries = 0; ; tries++) {
      // A pause that began while this call waited for its token counts too: the call waits it out and takes a fresh
      // token, so the calls held by a pause go out at the bucket's pace afterwards, not all at once.
      for (;;) {
        const paused = waitForHost(url, bucket, init);
        const local = paused && (await paused);
        if (local) return local;
        await bucket.take(init.cost ?? 1, init.signal);
        if ((hostPauses.get(url.host) ?? 0) <= clock.now()) break;
      }
      let response: Response;
      try {
        response = await attempt(url, init, bucket);
      } catch (error) {
        if (error instanceof BlockedHostError || error instanceof SwitchedOffError || init.signal?.aborted) throw error;
        if (tries >= maxRetries) {
          if (answersOf(url) === before && error instanceof Error) unanswered.set(error, before);
          throw error;
        }
        options.log?.warn('HTTP request failed, retrying', { url: redactUrl(target), attempt: tries, error: String(error) });
        await clock.sleep(baseDelayMs * 2 ** tries, init.signal);
        continue;
      }
      // 418: the IP is banned for the Retry-After time (Binance); never retried, but the host rests until then.
      if ((response.status === 418 || response.status === 429) && response.headers.has('retry-after')) {
        const pause = retryDelay(response, tries, bucket);
        hostPauses.set(url.host, Math.max(hostPauses.get(url.host) ?? 0, clock.now() + pause));
      }
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable) return response;
      const delay = retryDelay(response, tries, bucket);
      // A rate limit answer pauses every caller of the bucket (at most MAX_RETRY_AFTER_MS), also when this call
      // does not retry. A longer Retry-After is not waited for here: the response goes back to the caller.
      if (response.status === 429) bucket.pause(Math.min(delay, MAX_RETRY_AFTER_MS));
      if (delay > MAX_RETRY_AFTER_MS || tries >= maxRetries) return response;
      options.log?.warn('HTTP retry', { url: redactUrl(target), status: response.status, attempt: tries, delayMs: delay });
      await response.body?.cancel();
      if (response.status !== 429) await clock.sleep(delay, init.signal);
    }
  }

  return {
    configure(name, limit) {
      const existing = buckets.get(name);
      if (existing && sameLimit(existing.limit, limit)) return;
      buckets.set(name, new TokenBucket(limit, clock));
    },
    request,
    async json<T>(url: string, init?: HttpRequestInit): Promise<T> {
      const response = await request(url, init);
      const text = await response.text().catch((error: unknown) => {
        if (init?.signal?.aborted) throw error;
        throw new BadAnswerError(url, error);
      });
      if (!response.ok) throw new HttpError(response.status, url, text.slice(0, MAX_REFUSAL), retryAfterMs(response, clock.now(), bucketFor(init?.bucket ?? new URL(url).host).limit.retryAfterUnit));
      try {
        return JSON.parse(text) as T;
      } catch (error) {
        // Not the text: it can hold anything.
        throw new BadAnswerError(url, (error as Error).name);
      }
    },
  };
}
