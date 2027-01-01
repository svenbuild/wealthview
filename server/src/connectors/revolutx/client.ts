// Signed GET calls to the Revolut X REST API with two rate budgets (DESIGN.md 2.7).
import type { SyncContext } from '@wealthview/shared';
import { HttpError } from '../../http/index';
import { queryOf } from '../common';
import { said } from '../errors';
import { API_KEY_HEADER, loadPrivateKey, signRequest, SIGNATURE_HEADER, TIMESTAMP_HEADER } from './sign';

const API_HOST = 'revx.revolut.com';
const API_PREFIX = '/api';

// Revolut X allows 1000 tokens per minute (and 100 per second) per key. A token bucket lets through at most
// capacity + refill x 60 s in any minute: history 30 + 600 = 630, details 1 + 300 = 301, together 931.

/** History calls cost 1 token per day in the range (30 for a full window): 600 tokens/min = 20 full windows. */
export const HISTORY_BUCKET = 'revolutx-history';
/** Detail and balance calls (1 token each): max 5 per second. */
export const DETAIL_BUCKET = 'revolutx-detail';

type Bucket = typeof HISTORY_BUCKET | typeof DETAIL_BUCKET;

export interface RevolutXClient {
  /** `cost` in Revolut X tokens (default 1). */
  get<T>(path: string, query: Record<string, string | undefined>, bucket: Bucket, cost?: number): Promise<T>;
}

/** What a refusal of Revolut X means and what to do (its spec, 2026-12-31). Its own words stand in brackets. */
function refusal(error: HttpError): Error {
  const own = said(error.body, 'message') || `HTTP ${error.status}`;
  if (/timestamp/i.test(own)) return new Error(`This server's clock is wrong, so Revolut X rejects every request (${own}). Correct its date and time`);
  if (error.status === 401 && /whitelist|\bIP\b/i.test(own)) return new Error(`This Revolut X key isn't allowed from this server's IP address (${own}). Add the address to the key in Revolut X`);
  if (error.status === 401) return new Error(`Revolut X rejected the key (${own}). It was deleted or has expired, or the private key doesn't match the public key you entered in Revolut X`);
  if (error.status === 403) return new Error(`The Revolut X key doesn't have permission to read this (${own}). Create one that can read balances and transactions, and nothing else`);
  return error;
}

export function createClient(ctx: SyncContext): RevolutXClient {
  const apiKey = ctx.secrets.apiKey?.trim();
  const privateKeyPem = ctx.secrets.privateKey;
  if (!apiKey || !privateKeyPem) throw new Error('Revolut X API key and private key are required');
  const key = loadPrivateKey(privateKeyPem);
  // Revolut X sends Retry-After in milliseconds.
  ctx.http.configure(HISTORY_BUCKET, { capacity: 30, refillPerSec: 10, retryAfterUnit: 'milliseconds' });
  ctx.http.configure(DETAIL_BUCKET, { capacity: 1, refillPerSec: 5, retryAfterUnit: 'milliseconds' });

  return {
    get<T>(path: string, query: Record<string, string | undefined>, bucket: Bucket, cost = 1): Promise<T> {
      const queryText = queryOf(query).toString();
      const url = `https://${API_HOST}${API_PREFIX}${path}${queryText ? `?${queryText}` : ''}`;
      const answer = ctx.http.json<T>(url, {
        bucket,
        cost,
        signal: ctx.signal,
        // Called before every attempt, so each retry is signed with a fresh timestamp.
        prepare: () => {
          const timestamp = ctx.now().getTime();
          const signature = signRequest(key, { timestamp, method: 'GET', path: `${API_PREFIX}${path}`, query: queryText });
          return {
            headers: {
              Accept: 'application/json',
              [API_KEY_HEADER]: apiKey,
              [TIMESTAMP_HEADER]: String(timestamp),
              [SIGNATURE_HEADER]: signature,
            },
          };
        },
      });
      return answer.catch((error: unknown) => {
        throw error instanceof HttpError ? refusal(error) : error;
      });
    },
  };
}
