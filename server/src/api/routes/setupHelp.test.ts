// What makes setting up a source short: a file finds its source, the server makes the keys, a bank without https.
import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ImportFileResponse, SourcesResponse } from '@wealthview/shared';
import { connectors } from '../../connectors/index';
import { csvOf, IBANS } from '../../connectors/raiffeisen/testing';
import { getSource } from '../../db/repo/sources';
import { getSetting } from '../../db/repo/settings';
import { fakeHttp, jsonResponse } from '../../prices/testSupport';
import { sourceSecrets } from '../../sync/runner';
import { setup } from '../../sync/testing';
import { createTestServer } from '../../testServer';

const STATEMENT = 'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\nTopup,Current,2026-03-01 10:00:00,2026-03-01 10:00:02,Top-up by *5555,200.00,0.00,CHF,COMPLETED,250.00';
type Answer = (url: URL) => Response;

async function server(answer: Answer = () => jsonResponse({}, 500)) {
  const { http, calls } = fakeHttp(answer);
  const parts = setup({ now: '2026-03-10T12:00:00.000Z', connectors, http });
  const made = await createTestServer(parts);
  const send = async (method: 'POST' | 'PUT', url: string, payload: object) => {
    const response = await made.inject({ method, url, payload });
    return { status: response.statusCode, body: response.json() as Record<string, never> };
  };
  const keyOf = async (kind: string) => (await made.inject({ url: `/api/connectors/${kind}/key` })).json() as { publicKey: string };
  const drop = (name: string, data: string | Uint8Array) => send('POST', '/api/files', { name, data: Buffer.from(data).toString('base64') });
  return { ...parts, ...made, send, keyOf, drop, calls, sources: async () => ((await made.inject({ url: '/api/sources' })).json() as SourcesResponse).sources };
}

describe('a file', () => {
  it('finds out whose it is, makes the source once, then goes to the one that has its account', async () => {
    const app = await server();
    const bank = csvOf(IBANS.private, 500, [{ day: '2026-03-01', text: 'Gutschrift Muster AG', amount: 100 }]);
    const first = (await app.drop('a.csv', bank)).body as unknown as ImportFileResponse;
    expect([first.created, first.source.kind, first.added]).toEqual([true, 'raiffeisen', 2]);
    const second = (await app.drop('b.csv', bank)).body as unknown as ImportFileResponse;
    expect([second.created, second.source.id, second.added]).toEqual([false, first.source.id, 0]);
    expect(((await app.drop('c.csv', STATEMENT)).body as unknown as ImportFileResponse).source.kind).toBe('revolut');
    await app.sync.idle();
    const sources = await app.sources();
    // A source of files alone has no permission to ask for, and its sync is no failure.
    expect(sources.map((source) => [source.kind, source.consent, source.lastError])).toEqual([['raiffeisen', undefined, null], ['revolut', undefined, null]]);
  });

  it('of nobody known is refused and leaves nothing behind', async () => {
    const app = await server();
    const answer = await app.drop('photo.jpg', 'hello');
    expect([answer.status, String(answer.body.message)]).toEqual([400, expect.stringContaining('does not know this file')]);
    expect(await app.sources()).toEqual([]);
  });

  it('keeps the balance of a statement through later syncs', async () => {
    const app = await server();
    const { source } = (await app.drop('c.csv', STATEMENT)).body as unknown as ImportFileResponse;
    await app.sync.syncNow(source.id);
    await app.sync.idle();
    const balances = app.db.prepare('SELECT asset_id AS asset, amount FROM balance_snapshot').all();
    expect(balances).toEqual([{ asset: 'CHF', amount: '250' }]);
  });
});

describe('a key made here', () => {
  it('stays the same until a source has it, and only its public part is ever shown', async () => {
    const app = await server((url) => (url.pathname.endsWith('/balances') ? jsonResponse([]) : jsonResponse({}, 500)));
    const ask = async () => (await app.keyOf('revolutx')).publicKey;
    const [publicKey, again] = await Promise.all([ask(), ask()]);
    expect(publicKey).toMatch(/^-----BEGIN PUBLIC KEY-----/);
    expect(again).toBe(publicKey);
    expect(await ask()).toBe(publicKey);
    expect(getSetting(app.db, 'pending_key:revolutx')).not.toContain('PRIVATE');

    const made = await app.send('POST', '/api/sources', { kind: 'revolutx', name: 'Revolut X', config: {}, secrets: { apiKey: 'a'.repeat(64) }, ownKey: true });
    expect(made.status).toBe(200);
    expect(JSON.stringify(made.body)).not.toContain('PRIVATE KEY');
    const source = getSource(app.db, (made.body.source as { id: string }).id)!;
    expect(createPublicKey(sourceSecrets(source, app.masterKey!).privateKey!).export({ type: 'spki', format: 'pem' })).toBe(publicKey);
    // The next source gets a new one.
    expect(await ask()).not.toBe(publicKey);
  });

  it('is kept when the provider does not know it yet, with what to do', async () => {
    const app = await server(() => jsonResponse({}, 401));
    const { publicKey } = await app.keyOf('revolutx');
    const answer = await app.send('POST', '/api/sources', { kind: 'revolutx', name: 'Revolut X', config: {}, secrets: { apiKey: 'a'.repeat(64) }, ownKey: true });
    expect([answer.status, String(answer.body.message)]).toEqual([400, expect.stringContaining('does not accept the key')]);
    expect((await app.keyOf('revolutx')).publicKey).toBe(publicKey);
    expect(await app.sources()).toEqual([]);
  });

  it('is not made for a source that has none, nor without a login', async () => {
    const app = await server();
    expect((await app.inject({ url: '/api/connectors/kraken/key' })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/connectors/nonsense/key' })).statusCode).toBe(404);
    expect((await app.app.inject({ url: '/api/connectors/revolutx/key' })).statusCode).toBe(401);
  });
});

describe('Revolut without a public https address', () => {
  const RETURN = 'https://localhost/api/bank/callback';
  const session = { session_id: 's-1', accounts: [{ uid: 'u', identification_hash: 'h', name: 'Anna Muster', currency: 'CHF' }], access: { valid_until: '2026-09-01T00:00:00Z' } };
  const bank = (application: object, accounts = session.accounts): Answer => (url) =>
    url.pathname === '/application' ? jsonResponse({ environment: 'PRODUCTION', redirect_urls: [RETURN], ...application })
      : url.pathname === '/auth' ? jsonResponse({ url: 'https://bank.example/allow' })
        : url.pathname === '/sessions' ? jsonResponse({ ...session, accounts })
          : jsonResponse(url.pathname.endsWith('/balances') ? { balances: [] } : { transactions: [] });
  const create = (app: Awaited<ReturnType<typeof server>>) => app.send('POST', '/api/sources', { kind: 'revolut', name: 'Revolut', config: { appId: 'app-1', returnUrl: RETURN }, secrets: {}, ownKey: true });

  it('takes the address the browser was sent to', async () => {
    const app = await server(bank({}));
    const { publicKey } = await app.keyOf('revolut');
    const { id } = (await create(app)).body.source as { id: string };
    const [head, body, signature] = app.calls.find((call) => call.url.pathname === '/application')!.headers.Authorization!.replace('Bearer ', '').split('.') as [string, string, string];
    expect(verify('sha256', Buffer.from(`${head}.${body}`), createPublicKey(publicKey), Buffer.from(signature, 'base64url'))).toBe(true);
    expect((await app.send('POST', `/api/sources/${id}/consent`, {})).body.url).toBe('https://bank.example/allow');
    const { state, redirect_url } = JSON.parse(app.calls.find((call) => call.url.pathname === '/auth')!.body!) as { state: string; redirect_url: string };
    expect(redirect_url).toBe(RETURN);
    expect((await app.send('POST', '/api/bank/return', { address: 'nonsense' })).status).toBe(400);
    expect((await app.send('POST', '/api/bank/return', { address: `${RETURN}?error=access_denied&state=${state}` })).body.message).toBe('The access was not allowed');
    expect((await app.send('POST', '/api/bank/return', { address: ` ${RETURN}?state=${state}&code=good ` })).status).toBe(200);
    await app.sync.idle();
    expect((await app.sources())[0]!.consent).toEqual({ validUntil: '2026-09-01T00:00:00Z' });
  });

  it('says at once what is wrong with the application', async () => {
    const message = async (application: object) => String((await create(await server(bank(application)))).body.message);
    expect(await message({ environment: 'SANDBOX' })).toContain('Register one with Production');
    expect(await message({ redirect_urls: ['https://other.example/'] })).toContain(`Enter there: ${RETURN}`);
    expect(String((await create(await server(() => jsonResponse({}, 401)))).body.message)).toContain('does not accept the application');
  });

  it('says that the account has to be linked there first when none comes', async () => {
    const app = await server(bank({}, []));
    const { id } = (await create(app)).body.source as { id: string };
    await app.send('POST', `/api/sources/${id}/consent`, {});
    const { state } = JSON.parse(app.calls.find((call) => call.url.pathname === '/auth')!.body!) as { state: string };
    expect((await app.send('POST', '/api/bank/return', { address: `${RETURN}?state=${state}&code=good` })).body.message).toContain('Link accounts');
  });
});
