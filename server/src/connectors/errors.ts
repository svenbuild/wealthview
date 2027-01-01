// What stopped a source, in words for the user: what happened and what to do. Errors a connector has words for itself
// pass as they are; the others come from the network and the services.
import { RetryLaterError, type SyncContext, type TestResult } from '@wealthview/shared';
import { errorMessage } from '../errorMessage';
import { BadAnswerError, HttpError } from '../http/index';

/** The services by their hosts; a source can ask several. */
const SERVICES: Record<string, string> = {
  'api.kraken.com': 'Kraken',
  'futures.kraken.com': 'Kraken Futures',
  'revx.revolut.com': 'Revolut X',
  'api.enablebanking.com': 'Enable Banking',
  'query1.finance.yahoo.com': 'Yahoo Finance',
  'api.etherscan.io': 'Etherscan',
  'api.blockscout.com': 'Blockscout',
};
const serviceOf = (url: string) => {
  const { host } = new URL(url);
  return SERVICES[host] ?? host;
};

/** What passes by itself is tried again after this, or when the source is due. */
const AGAIN_MS = 5 * 60_000;

/** Codes of a connection whose certificate is not valid (yet, or any more) by the clock of this server. */
const CLOCK_CODES = new Set(['CERT_NOT_YET_VALID', 'CERT_HAS_EXPIRED']);
const codeOf = (error: unknown): string => (error as { cause?: { code?: string }; code?: string } | null)?.cause?.code ?? (error as { code?: string } | null)?.code ?? '';

export function sourceError(error: unknown, source: string, now: Date): unknown {
  const later = (message: string, wait = AGAIN_MS) => new RetryLaterError(message, new Date(now.getTime() + Math.max(wait, AGAIN_MS)));
  if (error instanceof BadAnswerError) return later(`${serviceOf(error.url)} sent an incomplete or unreadable response. Nothing was changed.`);
  if (error instanceof HttpError) {
    const service = serviceOf(error.url);
    if (error.status === 429) return later(`Too many requests to ${service} for now.`, error.retryAfter ?? AGAIN_MS);
    if (error.status >= 500 || error.status === 408) return later(`${service} is having problems right now (HTTP ${error.status}).`, error.retryAfter ?? AGAIN_MS);
    if (error.status === 401 || error.status === 403) return new Error(`${service} denied access (HTTP ${error.status}). Check this source's key or enter a new one`);
    return new Error(`${service} rejected the request (HTTP ${error.status}). If this keeps happening, WealthView needs an update`);
  }
  if (!(error instanceof Error)) return error;
  if (CLOCK_CODES.has(codeOf(error))) return new Error(`The connection to ${source} isn't secure because this server's clock appears to be wrong. Check its date and time`);
  if (error.name === 'TimeoutError') return later(`${source} took too long to respond.`);
  if (error instanceof TypeError && /fetch failed|terminated/.test(error.message)) return later(`${source} could not be reached. Is this server connected to the internet?`);
  return error;
}

/** The service is away or busy: that says nothing about the key of a new source. */
export const passesByItself = (error: unknown, now: Date): boolean => sourceError(error, '', now) instanceof RetryLaterError;

/** What Connector.test() says about anything thrown. */
export const testFailed = (ctx: Pick<SyncContext, 'now'>, source: string, error: unknown): TestResult => ({ ok: false, message: errorMessage(sourceError(error, source, ctx.now())) });

/** The start of the text a service sent with a refusal, in quotes; empty when it said nothing. */
export function said(body: string, field: string): string {
  try {
    const text = (JSON.parse(body) as Record<string, unknown>)[field];
    return typeof text === 'string' && text !== '' ? `"${text.slice(0, 200)}"` : '';
  } catch {
    return '';
  }
}
