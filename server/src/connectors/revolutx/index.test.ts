import { describe, expect, it } from 'vitest';
import { createFakeApi } from './fakeApi';
import { revolutxConnector } from './index';

const NOW = '2025-03-15T12:00:00.000Z';
// Official example of GET /1.0/balances.
const BALANCES = [
  { currency: 'BTC', available: '1.25000000', reserved: '0.10000000', total: '1.35000000' },
  { currency: 'ETH', available: '10.00000000', reserved: '0.00000000', staked: '32.00000000', total: '42.00000000' },
  { currency: 'USD', available: '5400.50', reserved: '100.00', total: '5500.50' },
];

const rateLimited = (retryAfter: string) =>
  new Response(JSON.stringify({ message: 'Rate Limit Exceeded' }), { status: 429, headers: { 'retry-after': retryAfter } });

describe('Revolut X connector', () => {
  it('has one exchange account with full history', async () => {
    const api = createFakeApi({ now: NOW });
    expect(await revolutxConnector.listAccounts(api.ctx)).toEqual([
      { externalId: 'main', name: 'Revolut X', type: 'exchange', chain: null, historyComplete: true },
    ]);
  });

  it('reports total balances (incl. staked) as aligned snapshots', async () => {
    const api = createFakeApi({ now: NOW, balances: BALANCES });
    const balances = await revolutxConnector.fetchBalances!(api.ctx);
    expect(balances.map((balance) => [balance.asset, balance.amount, balance.aligned, balance.time])).toEqual([
      ['BTC', '1.35', true, NOW],
      ['ETH', '42', true, NOW],
      ['USD', '5500.5', true, NOW],
    ]);
    expect(balances[2]!.assetInfo).toMatchObject({ id: 'USD', kind: 'fiat', decimals: 2 });
    expect(balances[1]!.assetInfo).toMatchObject({ id: 'ETH', kind: 'crypto', decimals: 18 });
    expect(balances[0]!.assetInfo).toMatchObject({ id: 'BTC', kind: 'crypto', decimals: 8 });
    expect(api.state.calls.map((call) => call.path)).toEqual(['/api/1.0/balances']);
    expect(api.state.signatureFailures).toBe(0);
  });

  it('test() makes one harmless signed read call and reminds that the key must be read-only', async () => {
    const api = createFakeApi({ now: NOW, balances: BALANCES });
    const result = await revolutxConnector.test(api.ctx);
    expect(result).toMatchObject({ ok: true, message: 'Connected, 3 balances' });
    expect(result.warnings?.[0]).toContain('read-only');
    expect(api.state.calls.map((call) => call.path)).toEqual(['/api/1.0/balances']);
  });

  it('test() fails with a readable message for a rejected key, a bad private key or missing secrets', async () => {
    const api = createFakeApi({ now: NOW });
    api.ctx.secrets = { ...api.ctx.secrets, apiKey: 'other-key' };
    expect(await revolutxConnector.test(api.ctx)).toMatchObject({ ok: false, message: expect.stringMatching(/does not accept the key \("Unauthorized"\)/) });
    api.ctx.secrets = { apiKey: 'test-api-key', privateKey: 'garbage' };
    expect(await revolutxConnector.test(api.ctx)).toEqual({ ok: false, message: 'Revolut X private key is not a valid PEM key' });
    api.ctx.secrets = {};
    expect(await revolutxConnector.test(api.ctx)).toEqual({ ok: false, message: 'Revolut X API key and private key are required' });
  });

  it('honors a 429 Retry-After in milliseconds and re-signs the retry with a fresh timestamp', async () => {
    const api = createFakeApi({ now: NOW, balances: BALANCES, queued: [rateLimited('1500')] });
    const balances = await revolutxConnector.fetchBalances!(api.ctx);
    // The snapshot is dated after the successful read, not before the wait.
    expect(balances[0]!.time).toBe('2025-03-15T12:00:01.500Z');
    expect(api.sleeps).toContain(1500);
    expect(api.sleeps.every((ms) => ms < 60_000)).toBe(true);
    const [first, retry] = api.state.calls;
    expect(retry!.time - first!.time).toBe(1500);
    // Both attempts passed the signature check of the fake API, the retry with its own timestamp.
    expect(api.state.signatureFailures).toBe(0);
  });

  it('honors a 429 on a history call too', async () => {
    const api = createFakeApi({ now: '2024-01-20T00:00:00.000Z', queued: [rateLimited('2500')] });
    const pages = [];
    for await (const page of revolutxConnector.fetchEntries!(api.ctx, { checkpoint: null, window: null, cursor: null })) pages.push(page);
    expect(pages).toHaveLength(1);
    expect(api.sleeps).toContain(2500);
    expect(api.listCalls()).toHaveLength(2);
  });
});
