// What the user reads when a service refuses, breaks off or is away: every source through the real sync. Invented keys.
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SourceKind } from '@wealthview/shared';
import { getSyncState, insertSource } from '../db/repo/sources';
import { fakeClock } from '../http/testing';
import { createHttp } from '../http/index';
import { sealSecrets } from '../secrets/index';
import { setup } from '../sync/testing';
import { DEFAULT_ALLOWED_HOSTS } from '../config';
import { connectors } from './index';

const NOW = '2026-06-10T12:00:00.000Z';
const pem = (type: 'ed25519' | 'rsa') => (type === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ed25519')).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const SESSION = JSON.stringify({ session_id: 's-1', accounts: [{ uid: 'u-1', identification_hash: 'h-1', name: 'Anna Muster', currency: 'CHF' }], access: { valid_until: '2026-12-01T00:00:00Z' } });
const SOURCES: Record<Exclude<SourceKind, 'raiffeisen' | 'finanzeninvest'>, { config: Record<string, unknown>; secrets: Record<string, string> }> = {
  kraken: { config: {}, secrets: { apiKey: 'publicPartOfAKey', apiSecret: Buffer.from('an invented secret').toString('base64') } },
  revolutx: { config: {}, secrets: { apiKey: 'publicPartOfAKey', privateKey: pem('ed25519') } },
  revolut: { config: { appId: 'app-1' }, secrets: { privateKey: pem('rsa'), session: SESSION } },
  onekey: { config: { evmAddresses: [{ label: 'Main', address: `0x${'1'.repeat(40)}`, chains: ['1'] }] }, secrets: { etherscanApiKey: 'INVENTEDKEY' } },
};
type Kind = keyof typeof SOURCES;

/** The state of a source after a sync whose every question is answered like this. */
async function after(kind: Kind, answer: () => Response | Promise<Response>) {
  const context = setup({ now: NOW, connectors: { [kind]: connectors[kind] }, http: createHttp({ allowedHosts: DEFAULT_ALLOWED_HOSTS, clock: fakeClock(Date.parse(NOW)), fetch: (async () => answer()) as typeof fetch }) });
  const { config, secrets } = SOURCES[kind];
  insertSource(context.db, { id: kind, kind, name: kind, config, secretEnc: sealSecrets(context.masterKey!, kind, secrets), enabled: true, syncIntervalMin: 60, createdAt: NOW });
  await context.sync.syncNow(kind);
  await context.sync.idle();
  const state = getSyncState(context.db, kind)!;
  const test = await context.sync.testSource(kind);
  return { error: state.lastError, waits: state.retryAt !== null, retryAt: state.retryAt, test: test.message };
}
const json = (body: unknown, status = 200, headers = {}) => () => Response.json(body, { status, headers });
const throwing = (error: Error) => () => {
  throw error;
};
const network = (code: string) => throwing(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) }));
const KINDS = Object.keys(SOURCES) as Kind[];

describe.each(KINDS)('%s', (kind) => {
  it.each([
    ['is away', () => new Response('<html>Bad gateway</html>', { status: 502 }), /is having problems right now \(HTTP 502\)/, true],
    ['cannot be reached', network('ENOTFOUND'), /could not be reached. Is this server connected/, true],
    ['does not answer in time', throwing(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), /took too long to respond/, true],
    ['meets a wrong clock', network('CERT_NOT_YET_VALID'), /Check its date and time/, false],
    ['answers with a page', () => new Response('<html>Hello</html>'), /incomplete or unreadable/, true],
    ['breaks off', () => new Response('{"error":[],"result":{"ledger":{"L1'), /incomplete or unreadable/, true],
  ])('that %s is said in plain words, and waits when it passes by itself', async (_name, answer, words, waits) => {
    const { error, waits: waiting, test } = await after(kind, answer);
    expect(error).toMatch(words);
    expect(waiting).toBe(waits);
    // The button "Test" says the same.
    expect(test).toMatch(words);
    expect(error).not.toMatch(/https?:|JSON|Unexpected|TypeError|undefined/);
  }, 20_000);
});

it.each<[string, Kind, () => Response, RegExp, boolean]>([
  ['a wrong key', 'revolutx', json({ message: 'Unauthorized' }, 401), /rejected the key/, false],
  ['another address', 'revolutx', json({ message: 'API key can only be used for authentication from whitelisted IP' }, 401), /isn't allowed from this server's IP address/, false],
  ['a missing right', 'revolutx', json({ message: 'Forbidden' }, 403), /doesn't have permission to read this/, false],
  ['a wrong clock', 'revolutx', json({ message: 'Request timestamp is in the future' }, 409), /server's clock is wrong/, false],
  ['too many questions', 'revolutx', json({ message: 'Rate Limit Exceeded' }, 429, { 'retry-after': '3600000' }), /Too many requests/, true],
  ['a wrong application', 'revolut', json({ code: 401, message: 'Unauthorized', error: 'UNAUTHORIZED_ACCESS' }, 401), /rejected the application/, false],
  ['an access that was taken back', 'revolut', json({ code: 401, message: 'Session is revoked', error: 'REVOKED_SESSION' }, 401), /Renew it with/, false],
  ['a bank that is away', 'revolut', json({ code: 400, message: 'Error interacting with ASPSP', error: 'ASPSP_ERROR' }, 400), /Revolut is not responding to Enable Banking right now/, true],
  ['bookings too far back', 'revolut', json({ code: 422, message: 'Wrong transactions period requested', error: 'WRONG_TRANSACTIONS_PERIOD' }, 422), /Renew it/, false],
  ['enough questions for now', 'revolut', json({ code: 429, message: 'ASPSP Rate limit exceeded', error: 'ASPSP_RATE_LIMIT_EXCEEDED' }, 429), /request limit is reached/, true],
  ['a wrong key', 'onekey', json({ status: '0', message: 'NOTOK', result: 'Invalid API Key (#err2)' }), /Etherscan doesn't recognize this API key/, false],
  ['the calls of a day', 'onekey', json({ status: '0', message: 'NOTOK', result: 'Max daily rate limit reached. 100000 (100%) of 100000 day/limit' }), /free Etherscan calls are used up/, true],
  ['the calls of a chain', 'onekey', json({ status: '0', message: 'NOTOK', result: 'Community Free API limit reached. Resets 2026-06-10 18:00:00 UTC. For higher limits, please upgrade' }), /free Etherscan calls are used up/, true],
])('%s at %s has its own words', async (_name, kind, answer, words, waits) => {
  const { error, waits: waiting } = await after(kind, answer);
  expect(error).toMatch(words);
  expect(waiting).toBe(waits);
}, 20_000);

it('waits as long as a service asks for', async () => {
  expect((await after('revolutx', json({}, 429, { 'retry-after': '3600000' }))).retryAt).toBe('2026-06-10T13:00:00.000Z');
  expect((await after('onekey', json({ status: '0', message: 'NOTOK', result: 'Community Free API limit reached. Resets 2026-06-10 18:00:00 UTC.' }))).retryAt).toBe('2026-06-10T18:00:00.000Z');
});
