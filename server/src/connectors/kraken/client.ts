// Signed calls to the Kraken private REST API (DESIGN.md 3.1, 2.7).
import { createHash, createHmac } from 'node:crypto';
import { RetryLaterError, type BucketLimit, type SyncContext } from '@wealthview/shared';
import { BadAnswerError, HttpError, realClock } from '../../http/index';

const KRAKEN_API = 'https://api.kraken.com';

/**
 * Starter tier: counter max 15, decay 0.33/s. One token below the max, so the counter on Kraken's side
 * stays under 15 even with rounding.
 */
const KRAKEN_LIMIT: BucketLimit = { capacity: 14, refillPerSec: 0.33 };

/** Ledgers costs +2 (developer guide) or +4 (support page); the safe value is used. */
export const HISTORY_COST = 4;

/** Rate limit answers are retried this many times, waiting RATE_LIMIT_WAIT_MS, then twice as long each time. */
const RATE_LIMIT_RETRIES = 5;
const RATE_LIMIT_WAIT_MS = 15_000;
/** Longest wait after a rate limit answer (also for the time in `EService: Throttled: <time>`). */
const MAX_THROTTLE_WAIT_MS = 5 * 60_000;

export class KrakenApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KrakenApiError';
  }
}

/** The right a call needs, as Kraken names it where a key is made. */
const RIGHTS: Record<string, string> = { BalanceEx: 'Funds "Query"', Ledgers: 'Data "Query ledger entries"' };

/** What Kraken's error means and what to do (docs.kraken.com, "Spot errors", 2026-12-31). Its own words stand at the end. */
function refusal(errors: string[], method: string, now: number): Error {
  const own = ` (${errors.join(', ')})`;
  const has = (...starts: string[]) => errors.some((error) => starts.some((start) => error.replace(/\s/g, '').startsWith(start.replace(/\s/g, ''))));
  const later = (message: string, minutes: number) => new RetryLaterError(`${message}${own}.`, new Date(now + minutes * 60_000));
  if (has('EGeneral:Temporary lockout')) return later('Kraken has locked every key used from this internet address for about 20 minutes, because one that does not exist was used too often', 20);
  if (has('EAPI:Rate limit', 'EService:Throttled', 'EAuth:Rate limit', 'EAuth:Too many')) return later('Kraken was asked too often for now', 5);
  if (has('EService:', 'EGeneral:Internal error')) return later('Kraken is not available right now, usually for maintenance', 5);
  const text = has('EAPI:Invalid key')
    ? 'Kraken does not know this API key. It was deleted, has expired, was not copied whole, or may not be used from the address of this server. Make a new one and enter it here'
    : has('EAPI:Invalid signature')
      ? 'The private key does not belong to this API key. Copy both again from Kraken'
      : has('EAPI:Invalid nonce')
        ? 'Kraken refused the number of the request. Another program uses the same key, or the clock of this server was ahead. Make a key only for WealthView'
        : has('EGeneral:Permission denied', 'EAccount:Invalid permissions')
          ? `The Kraken key lacks a right${RIGHTS[method] ? `: ${RIGHTS[method]}` : ''}, or may not be used from the address of this server. Change it at Kraken, Settings, API`
          : has('EAuth:Account')
            ? 'Kraken has closed or not yet opened the account. Sign in at Kraken, it says why'
            : 'Kraken refused the question';
  return new KrakenApiError(`${text}${own}`);
}

export interface ClientOptions {
  /** Milliseconds for the nonce (real time, so nonces keep increasing across restarts). */
  nowMs?: () => number;
  /** Wait between retries after a rate limit answer. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** API-Sign = base64(HMAC-SHA512(base64decode(secret), path + SHA256(nonce + postBody))). */
export function sign(path: string, nonce: string, postBody: string, secret: string): string {
  const hash = createHash('sha256')
    .update(nonce + postBody)
    .digest();
  return createHmac('sha512', Buffer.from(secret, 'base64'))
    .update(path)
    .update(hash)
    .digest('base64');
}

/** State per API key, shared by every call of that key in this process (sync, test, retries). */
interface KeyState {
  lastNonce: number;
  /**
   * Tail of the queue of calls. A call (with its retries and rate limit waits) runs only after the previous one has
   * finished, so nonces reach Kraken in order and a cooldown holds back every caller of the key.
   */
  queue: Promise<void>;
  /** After a rate limit answer no call of the key is sent before this time (ms), even if the waiting call is aborted. */
  cooldownUntil: number;
}

const keyStates = new Map<string, KeyState>();

/** Short id of a key, used for the limiter bucket and the key state (the key itself is not kept as map key). */
function keyId(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
}

function stateOf(apiKey: string): KeyState {
  const id = keyId(apiKey);
  let state = keyStates.get(id);
  if (!state) {
    state = { lastNonce: 0, queue: Promise.resolve(), cooldownUntil: 0 };
    keyStates.set(id, state);
  }
  return state;
}

/** Runs `task` after every earlier call of the same key has finished. */
function serialized<T>(state: KeyState, task: () => Promise<T>): Promise<T> {
  const result = state.queue.then(task);
  state.queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function isRateLimit(errors: string[]): boolean {
  return errors.some((error) => error.startsWith('EAPI:Rate limit exceeded') || isThrottled(error));
}

function isThrottled(error: string): boolean {
  return error.replace(/\s/g, '').startsWith('EService:Throttled');
}

/** Milliseconds until the Unix time (seconds) in `EService: Throttled: <time>`, or 0 if there is none. */
function throttledWaitMs(errors: string[], nowMs: number): number {
  const until = Number(errors.find(isThrottled)?.split(':').at(-1));
  return Number.isFinite(until) && until > 0 ? Math.min(MAX_THROTTLE_WAIT_MS, Math.max(0, until * 1000 - nowMs)) : 0;
}

function isInvalidNonce(errors: string[]): boolean {
  return errors.some((error) => error.startsWith('EAPI:Invalid nonce'));
}

/** Keys and secrets are base64 text; anything else (e.g. a pasted line break) is refused before it reaches a header. */
const KEY_FORMAT = /^[A-Za-z0-9+/=]+$/;

export type KrakenClient = <T>(method: string, params?: Record<string, string>, cost?: number) => Promise<T>;

/** Creates a caller for private methods with the key from the source secrets. */
export function createClient(ctx: SyncContext, options: ClientOptions = {}): KrakenClient {
  const apiKey = ctx.secrets.apiKey?.trim() ?? '';
  const apiSecret = ctx.secrets.apiSecret?.trim() ?? '';
  if (!apiKey || !apiSecret) throw new Error('Kraken API key and private key are required');
  // The message never contains the values.
  if (!KEY_FORMAT.test(apiKey) || !KEY_FORMAT.test(apiSecret)) throw new Error('Kraken API key or private key has invalid characters');
  const nowMs = options.nowMs ?? Date.now;
  const sleep = options.sleep ?? realClock.sleep;
  const state = stateOf(apiKey);
  const bucket = `kraken:${keyId(apiKey)}`;
  ctx.http.configure(bucket, KRAKEN_LIMIT);

  /** One HTTP request; `prepare` builds a fresh nonce and signature for every attempt of the limiter. */
  function send(method: string, params: Record<string, string>, cost: number): Promise<Response> {
    const path = `/0/private/${method}`;
    return ctx.http.request(`${KRAKEN_API}${path}`, {
      method: 'POST',
      bucket,
      cost,
      signal: ctx.signal,
      prepare: () => {
        state.lastNonce = Math.max(nowMs(), state.lastNonce + 1);
        const nonce = String(state.lastNonce);
        const body = new URLSearchParams({ nonce, ...params }).toString();
        return {
          body,
          headers: {
            'API-Key': apiKey,
            'API-Sign': sign(path, nonce, body, apiSecret),
            'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
          },
        };
      },
    });
  }

  /** Kraken's messages, with the key and secret removed in case an answer ever echoes them. */
  function messagesOf(payload: { error?: unknown }): string[] {
    const messages = Array.isArray(payload.error) ? payload.error.map(String) : [];
    return messages.map((message) => message.replaceAll(apiKey, '[redacted]').replaceAll(apiSecret, '[redacted]'));
  }

  async function callNow<T>(method: string, params: Record<string, string>, cost: number): Promise<T> {
    let rateLimitRetries = 0;
    let nonceRetried = false;
    for (;;) {
      const cooldown = state.cooldownUntil - nowMs();
      if (cooldown > 0) await sleep(cooldown, ctx.signal);
      const response = await send(method, params, cost);
      const url = `${KRAKEN_API}/0/private/${method}`;
      const text = await response.text().catch((error: unknown) => {
        ctx.signal.throwIfAborted();
        throw new BadAnswerError(url, error);
      });
      if (!response.ok) throw new HttpError(response.status, url);
      let payload: { error?: unknown; result?: T };
      try {
        payload = JSON.parse(text) as typeof payload;
      } catch {
        throw new BadAnswerError(url, 'no JSON');
      }
      // Kraken prefixes errors with E and warnings with W; a warning comes with a valid result.
      const messages = messagesOf(payload);
      const errors = messages.filter((message) => !message.startsWith('W'));
      const warnings = messages.filter((message) => message.startsWith('W'));
      if (warnings.length > 0) ctx.log.warn('Kraken warning', { method, warnings: warnings.join(', ') });
      if (errors.length === 0) {
        if (payload.result === undefined) throw new Error(`Kraken ${method}: answer has no result`);
        return payload.result;
      }
      if (isRateLimit(errors)) {
        // The cooldown also holds back the next caller when this call has no retries left.
        const backoff = Math.min(MAX_THROTTLE_WAIT_MS, RATE_LIMIT_WAIT_MS * 2 ** rateLimitRetries);
        const wait = Math.max(backoff, throttledWaitMs(errors, nowMs()));
        state.cooldownUntil = Math.max(state.cooldownUntil, nowMs() + wait);
        if (rateLimitRetries++ < RATE_LIMIT_RETRIES) {
          ctx.log.warn('Kraken rate limit, waiting', { method, error: errors.join(', '), waitMs: wait });
          continue;
        }
      }
      if (isInvalidNonce(errors) && !nonceRetried) {
        nonceRetried = true;
        ctx.log.warn('Kraken invalid nonce, retrying once with a fresh nonce', { method });
        continue;
      }
      throw refusal(errors, method, ctx.now().getTime());
    }
  }

  return (method, params = {}, cost = 1) => serialized(state, () => callNow(method, params, cost));
}
