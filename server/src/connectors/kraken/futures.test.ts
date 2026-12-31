// Open futures contracts, with invented numbers in the shape of Kraken's answers.
import type { SyncContext } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import { authent, checkFuturesKey, futuresBalances, positionEntries, readFutures } from './futures';

const KEYS = { futuresKey: 'publicKey', futuresSecret: Buffer.from('not a real key').toString('base64') };
const position = { side: 'long', symbol: 'PF_XBTUSD', price: 50_000, fillTime: '1970-01-01T00:00:00.000Z', size: 0.01, unrealizedPnl: 20, unrealizedFunding: -0.5, pnlCurrency: 'USD', maxFixedLeverage: 4 };

function context(answers: { permissions?: object; positions?: object[] } = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const request = async (url: string, init: { prepare(): { headers: Record<string, string> } }) => {
    calls.push({ url, headers: init.prepare().headers });
    if (url.includes('api-keys')) return Response.json({ permissions: answers.permissions ?? { general: 'READ_ONLY', transfer: 'NO_ACCESS' } });
    if (url.includes('openpositions')) return Response.json({ result: 'success', openPositions: answers.positions ?? [position] });
    return Response.json({ result: 'success', accounts: { flex: { currencies: { CHF: { quantity: 90.5 } } } } });
  };
  const ctx = { secrets: KEYS, http: { request }, now: () => new Date('2026-12-31T10:00:00Z'), signal: new AbortController().signal } as unknown as SyncContext;
  return { ctx, calls };
}

describe('Kraken Futures', () => {
  it.each([
    [{ general: 'FULL_ACCESS', transfer: 'NO_ACCESS' }, /may do more than read \(general FULL_ACCESS\)/],
    [{ general: 'READ_ONLY', transfer: 'FULL_ACCESS' }, /transfer FULL_ACCESS/],
    [{ general: 'NO_ACCESS', transfer: 'NO_ACCESS' }, /may not read/],
    [{ general: 'READ_ONLY', transfer: 'NO_ACCESS', something: 'NEW' }, /something NEW/],
    [{ general: 'READ_ONLY' }, /transfer unknown/],
  ])('refuses a key with %o', async (permissions, message) => {
    const { ctx, calls } = context({ permissions });
    expect((await checkFuturesKey(ctx)).join()).toMatch(message);
    await expect(readFutures(ctx)).rejects.toThrow(message);
    // Nothing else is asked with such a key.
    expect(calls.every((call) => call.url.includes('api-keys'))).toBe(true);
  });

  it.each([
    [() => Response.json({}, { status: 401 }), /does not accept the key \(HTTP 401\).*Futures trading API/],
    [() => Response.json({ result: 'error', error: 'authenticationError' }), /does not accept the key \(authenticationError\)/],
    [() => Response.json({ result: 'error', error: 'apiLimitExceeded' }), /does not answer right now \(apiLimitExceeded\)/],
    [() => Response.json({ result: 'error', error: `requiredArgumentMissing ${KEYS.futuresKey}` }), /refused the question \(requiredArgumentMissing \[redacted\]\)/],
    [() => new Response('<html>'), /Unreadable answer/],
  ])('says in plain words why it refuses', async (answer, message) => {
    const { ctx } = context();
    ctx.http.request = async () => answer();
    await expect(checkFuturesKey(ctx)).rejects.toThrow(message);
  });

  it('signs the path without its first part, with a new nonce every time', async () => {
    const { ctx, calls } = context();
    await readFutures(ctx);
    const [, positions] = calls;
    expect(positions!.url).toBe('https://futures.kraken.com/derivatives/api/v3/openpositions');
    expect(positions!.headers).toMatchObject({ APIKey: 'publicKey', Authent: authent(positions!.headers.Nonce!, '/api/v3/openpositions', KEYS.futuresSecret) });
    expect(new Set(calls.map((call) => call.headers.Nonce)).size).toBe(calls.length);
  });

  it('holds a position as its size at what one unit has made, and books only changes of the size', async () => {
    const state = await readFutures(context().ctx);
    const first = positionEntries(state, []);
    expect(first.entries).toMatchObject([{ accountExternalId: 'futures', kind: 'adjustment', asset: 'KRAKEN-FUTURES:PF_XBTUSD', amount: '0.01', quoteChf: 0, time: state.time }]);
    expect(first.assets).toMatchObject([{ symbol: 'BTC Futures', name: "Long 0.01 BTC from 50'000 USD, up to 4x", changes: true }]);
    expect(first.prices[0]!.usd * 0.01).toBeCloseTo(19.5, 9);
    expect(futuresBalances(state)).toMatchObject([{ asset: 'CHF', amount: '90.5' }, { asset: 'KRAKEN-FUTURES:PF_XBTUSD', amount: '0.01' }]);

    const ids = first.entries.map((entry) => entry.externalId);
    const later = (positions: object[]) => positionEntries({ ...state, time: '2027-01-02T10:00:00.000Z', positions: positions as never }, ids).entries.map((entry) => entry.amount);
    expect(later([position])).toEqual([]);
    expect(later([{ ...position, size: 0.004 }])).toEqual(['-0.006']);
    expect(later([])).toEqual(['-0.01']);
  });

  it('books a smaller position when it was traded, not when it was seen', async () => {
    const state = await readFutures(context().ctx);
    const ids = positionEntries(state, []).entries.map((entry) => entry.externalId);
    const at = (positions: object[], tradedAt: string | null) => positionEntries({ time: '2027-01-01T00:10:00.000Z', positions: positions as never }, ids, tradedAt).entries.map((entry) => entry.time);
    expect(at([], '2026-12-31T22:50:00.000Z')).toEqual(['2026-12-31T22:50:00.000Z']);
    // A trade from before the position was known, or none: when it was seen. So is one that got larger.
    for (const tradedAt of [null, '2026-12-30T10:00:00.000Z']) expect(at([], tradedAt)).toEqual(['2027-01-01T00:10:00.000Z']);
    expect(at([{ ...position, size: 0.02 }], '2026-12-31T22:50:00.000Z')).toEqual(['2027-01-01T00:10:00.000Z']);
  });

  it('refuses a gain in another currency than dollars', async () => {
    await expect(readFutures(context({ positions: [{ ...position, symbol: 'PI_XBTUSD', pnlCurrency: 'XBT' }] }).ctx)).rejects.toThrow(/PI_XBTUSD is in XBT/);
  });

  it('shows a loss as a negative worth', async () => {
    const { prices, assets } = positionEntries(await readFutures(context({ positions: [{ ...position, side: 'short', unrealizedPnl: -8, unrealizedFunding: 0 }] }).ctx), []);
    expect(prices[0]!.usd * 0.01).toBeCloseTo(-8, 9);
    expect(assets[0]!.name).toContain('Short');
  });
});
