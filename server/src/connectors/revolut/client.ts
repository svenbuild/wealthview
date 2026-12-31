// Read-only calls to the account data of a bank through Enable Banking (https://enablebanking.com/docs/api/reference/).
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { HttpError } from '../../http/index';
import { DAY_MS, RetryLaterError, type SyncContext } from '@wealthview/shared';
import { queryOf } from '../common';
import { said } from '../errors';

const HOST = 'api.enablebanking.com';
const TOKEN_SECONDS = 600;
/** The bank answers only a few times a day while the user is not there. */
const REST_MS = DAY_MS / 4;

const base64 = (value: string | object) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export function loadKey(pem: string | undefined): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey((pem ?? '').trim());
  } catch {
    throw new Error('The private key cannot be read. Paste the whole .pem file, from BEGIN to END.');
  }
  if (key.asymmetricKeyType !== 'rsa') throw new Error('The private key must be an RSA key');
  return key;
}

/** Text codes of Enable Banking (its reference, ErrorCode, 2026-12-31): the access is over, or never was. */
const CONSENT_OVER = new Set(['EXPIRED_SESSION', 'CLOSED_SESSION', 'REVOKED_SESSION', 'SESSION_DOES_NOT_EXIST', 'WRONG_SESSION_STATUS', 'ASPSP_PSU_ACTION_REQUIRED', 'ASPSP_ACCOUNT_NOT_ACCESSIBLE', 'ACCOUNT_DOES_NOT_EXIST']);
/** The bank itself does not answer. */
const BANK_AWAY = new Set(['ASPSP_ERROR', 'ASPSP_TIMEOUT']);

/** The bank's access was not allowed yet, or its time is over. */
export class ConsentNeededError extends Error {
  constructor() {
    super('Revolut does not allow the access (any more). Allow it with the button of this source.');
    this.name = 'ConsentNeededError';
  }
}

export interface BankClient {
  get<T>(path: string, query?: Record<string, string | undefined>): Promise<T>;
  post<T>(path: string, body: object): Promise<T>;
}

export function createClient(ctx: SyncContext): BankClient {
  const appId = String(ctx.config.appId ?? '').trim();
  const key = loadKey(ctx.secrets.privateKey);
  ctx.http.configure(HOST, { capacity: 5, refillPerSec: 2 });
  const token = () => {
    const now = Math.floor(ctx.now().getTime() / 1000);
    const text = `${base64({ typ: 'JWT', alg: 'RS256', kid: appId })}.${base64({ iss: 'enablebanking.com', aud: HOST, iat: now, exp: now + TOKEN_SECONDS })}`;
    return `${text}.${sign('sha256', Buffer.from(text), key).toString('base64url')}`;
  };
  /** What a refusal means and what to do. Its own words stand in brackets. */
  const refusal = (error: HttpError, path: string, body?: { redirect_url?: string }): Error => {
    const code = said(error.body, 'error').replaceAll('"', '');
    const own = code || `HTTP ${error.status}`;
    if (error.status === 429 || code === 'ASPSP_RATE_LIMIT_EXCEEDED') return new RetryLaterError('Revolut was asked often enough for now.', new Date(ctx.now().getTime() + REST_MS));
    if (CONSENT_OVER.has(code)) return new ConsentNeededError();
    if (BANK_AWAY.has(code)) return new RetryLaterError(`Revolut does not answer Enable Banking right now (${own}).`, new Date(ctx.now().getTime() + REST_MS / 6));
    if (code === 'WRONG_TRANSACTIONS_PERIOD') return new Error('Revolut gives bookings of more than 90 days ago only right after you allow the access. Allow it again with the button of this source');
    if (code === 'REDIRECT_URI_NOT_ALLOWED') return new Error(`Enable Banking does not know the address of this WealthView. Add this one to the redirect URLs of the application: ${body?.redirect_url ?? ''}`);
    if (code === 'NO_ACCOUNTS_ADDED') return new Error('The application at Enable Banking has no account linked yet. Link your Revolut account there (API applications, Activate by linking accounts)');
    if (code === 'UNAUTHORIZED_IP') return new Error('The application at Enable Banking may not be used from the address of this server');
    // Without a code it is the access, unless the application itself is asked about.
    if (error.status === 401 || error.status === 403) return code === '' && path.startsWith('/accounts') ? new ConsentNeededError() : new Error(`Enable Banking does not accept the application (${own}). The application ID and the private key have to belong together, the application has to be active, and the clock of this server right`);
    return error;
  };
  const call = async <T>(path: string, body?: object): Promise<T> => {
    try {
      return await ctx.http.json<T>(`https://${HOST}${path}`, {
        // A refusal for today is not asked again and again.
        maxRetries: 1,
        signal: ctx.signal,
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        prepare: () => ({ headers: { Accept: 'application/json', Authorization: `Bearer ${token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) } }),
      });
    } catch (error) {
      throw error instanceof HttpError ? refusal(error, path, body) : error;
    }
  };
  return {
    get: (path, query = {}) => {
      const text = queryOf(query).toString();
      return call(text ? `${path}?${text}` : path);
    },
    post: call,
  };
}
