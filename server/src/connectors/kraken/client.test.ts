import { describe, expect, it } from 'vitest';
import { RetryLaterError } from '@wealthview/shared';
import { createClient, KrakenApiError, sign } from './client';
import { fakeKraken, type KrakenCall } from './testing';

describe('Kraken signature', () => {
  it('matches the official test vector', () => {
    const secret = 'kQH5HW/8p1uGOVjbgWA7FunAmGO8lsSUXNsu3eow76sz84Q18fWxnyRzBHCd3pd5nE9qa99HAZtuZuj6F1huXg==';
    const body = 'nonce=1616492376594&ordertype=limit&pair=XBTUSD&price=37500&type=buy&volume=1.25';
    expect(sign('/0/private/AddOrder', '1616492376594', body, secret)).toBe(
      '4/dpxb3iT4tp/ZCVEwSnEsLxx0bqyhLpdfOpc6fn7OR8+UClSV5n9E6aSS8MPtnRfp32bAb0nmbRn6H8ndwLUQ==',
    );
  });

  it('sends key, signature and nonce in the form body', async () => {
    const kraken = fakeKraken({ methods: { BalanceEx: { error: [], result: {} } } });
    const ctx = kraken.context({ apiKey: 'sigKey', apiSecret: Buffer.from('secret').toString('base64') });
    await createClient(ctx, kraken.clientOptions)('BalanceEx');
    const [call] = kraken.calls;
    const nonce = call!.params.get('nonce')!;
    expect(call!.headers['API-Key']).toBe('sigKey');
    expect(call!.headers['API-Sign']).toBe(sign('/0/private/BalanceEx', nonce, call!.params.toString(), Buffer.from('secret').toString('base64')));
  });
});

describe('Kraken nonce', () => {
  it('stays strictly increasing in arrival order under concurrent calls, also with a frozen clock', async () => {
    // Earlier requests take longer on the network, so without the per-key queue later nonces would arrive first.
    const kraken = fakeKraken({ methods: { BalanceEx: { error: [], result: {} } }, latencyMs: (n) => 20 - n });
    const options = { ...kraken.clientOptions, nowMs: () => 1_700_000_000_000 };
    // Two clients of the same key (e.g. a sync and a test() at the same time) share one nonce sequence.
    const first = createClient(kraken.context({ apiKey: 'nonceKey', apiSecret: 'c2VjcmV0' }), options);
    const second = createClient(kraken.context({ apiKey: 'nonceKey', apiSecret: 'c2VjcmV0' }), options);
    await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? first : second)('BalanceEx')));
    const nonces = kraken.calls.map((call) => Number(call.params.get('nonce')));
    expect(nonces).toHaveLength(20);
    for (let i = 1; i < nonces.length; i++) expect(nonces[i]).toBeGreaterThan(nonces[i - 1]!);
  });
});

describe('Kraken error payloads', () => {
  function sequence(...payloads: unknown[]) {
    let index = 0;
    return () => payloads[Math.min(index++, payloads.length - 1)];
  }

  function client(handler: (call: KrakenCall) => unknown, key = 'errorKey') {
    const kraken = fakeKraken({ methods: { BalanceEx: handler } });
    return { kraken, call: createClient(kraken.context({ apiKey: key, apiSecret: 'c2VjcmV0' }), kraken.clientOptions) };
  }

  it('retries EAPI:Rate limit exceeded and EService:Throttled with growing waits', async () => {
    const { kraken, call } = client(
      sequence({ error: ['EAPI:Rate limit exceeded'] }, { error: ['EService: Throttled: 1763704800'] }, { error: [], result: { ok: 1 } }),
    );
    expect(await call('BalanceEx')).toEqual({ ok: 1 });
    expect(kraken.calls).toHaveLength(3);
    expect(kraken.clock.sleeps.filter((ms) => ms >= 15_000)).toEqual([15_000, 30_000]);
  });

  it('waits until the time in EService:Throttled when it is later than the backoff', async () => {
    const until = Math.floor(Date.parse('2026-11-21T06:01:00Z') / 1000);
    const { kraken, call } = client(sequence({ error: [`EService: Throttled: ${until}`] }, { error: [], result: { ok: 1 } }), 'throttleKey');
    expect(await call('BalanceEx')).toEqual({ ok: 1 });
    expect(kraken.clock.sleeps.filter((ms) => ms >= 15_000)).toEqual([60_000]);
  });

  it('caps the wait for a far Throttled time at 5 minutes', async () => {
    const until = Math.floor(Date.parse('2026-11-21T07:00:00Z') / 1000);
    const { kraken, call } = client(sequence({ error: [`EService:Throttled: ${until}`] }, { error: [], result: { ok: 1 } }), 'capKey');
    await call('BalanceEx');
    expect(kraken.clock.sleeps.filter((ms) => ms >= 15_000)).toEqual([300_000]);
  });

  it('holds back other calls of the same key while one waits for a rate limit', async () => {
    const until = Math.floor(Date.parse('2026-11-21T06:01:00Z') / 1000);
    const { kraken, call } = client(sequence({ error: [`EService: Throttled: ${until}`] }, { error: [], result: { ok: 1 } }), 'queueKey');
    await Promise.all([call('BalanceEx'), call('BalanceEx')]);
    const times = kraken.calls.map((item) => item.time - kraken.calls[0]!.time);
    expect(times).toHaveLength(3);
    expect(times[1]).toBe(60_000);
    expect(times[2]).toBeGreaterThanOrEqual(60_000);
  });

  it('keeps the cooldown for other callers when the waiting call is aborted', async () => {
    const until = Math.floor(Date.parse('2026-11-21T06:01:00Z') / 1000);
    const abort = new AbortController();
    const kraken = fakeKraken({
      methods: {
        BalanceEx: () => {
          if (kraken.calls.length > 1) return { error: [], result: { ok: 1 } };
          abort.abort(new Error('stopped'));
          return { error: [`EService: Throttled: ${until}`] };
        },
      },
    });
    const secrets = { apiKey: 'cooldownKey', apiSecret: 'c2VjcmV0' };
    const first = createClient(kraken.context(secrets, abort.signal), kraken.clientOptions);
    const second = createClient(kraken.context(secrets), kraken.clientOptions);
    const results = await Promise.allSettled([first('BalanceEx'), second('BalanceEx')]);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'fulfilled']);
    expect(kraken.calls).toHaveLength(2);
    expect(kraken.calls[1]!.time - kraken.calls[0]!.time).toBeGreaterThanOrEqual(60_000);
  });

  it('gives up after 5 rate limit retries and keeps the cooldown of the last answer', async () => {
    const answers = Array.from({ length: 6 }, () => ({ error: ['EAPI:Rate limit exceeded'] }));
    const { kraken, call } = client(sequence(...answers, { error: [], result: { ok: 1 } }), 'lastCooldownKey');
    await expect(call('BalanceEx')).rejects.toThrow('EAPI:Rate limit exceeded');
    expect(kraken.calls).toHaveLength(6);
    expect(await call('BalanceEx')).toEqual({ ok: 1 });
    // The 6th answer sets a cooldown (15 s * 2^5, capped at 5 min) that the next call waits for.
    const gap = kraken.calls[6]!.time - kraken.calls[5]!.time;
    expect(gap).toBeGreaterThanOrEqual(300_000);
    expect(gap).toBeLessThan(301_000);
  });

  it('returns the result when Kraken sends only a warning', async () => {
    const { call } = client(() => ({ error: ['WGeneral:Something to know'], result: { ok: 1 } }), 'warningKey');
    expect(await call('BalanceEx')).toEqual({ ok: 1 });
  });

  it('retries EAPI:Invalid nonce once with a fresh nonce, then fails', async () => {
    const once = client(sequence({ error: ['EAPI:Invalid nonce'] }, { error: [], result: { ok: 1 } }), 'nonceOnce');
    expect(await once.call('BalanceEx')).toEqual({ ok: 1 });
    const [first, second] = once.kraken.calls.map((item) => Number(item.params.get('nonce')));
    expect(second).toBeGreaterThan(first!);

    const twice = client(() => ({ error: ['EAPI:Invalid nonce'] }), 'nonceTwice');
    await expect(twice.call('BalanceEx')).rejects.toThrow('EAPI:Invalid nonce');
    expect(twice.kraken.calls).toHaveLength(2);
  });

  it('fails at once with the message on EAPI:Invalid key and other errors', async () => {
    const invalid = client(() => ({ error: ['EAPI:Invalid key'] }));
    await expect(invalid.call('BalanceEx')).rejects.toThrow(KrakenApiError);
    expect(invalid.kraken.calls).toHaveLength(1);
    const denied = client(() => ({ error: ['EGeneral:Permission denied'] }));
    await expect(denied.call('BalanceEx')).rejects.toThrow('The Kraken key is missing a permission: Funds "Query"');
  });

  it.each([
    ['EAPI:Invalid key', /doesn't recognize this API key/, false],
    ['EAPI:Invalid signature', /private key doesn't match/, false],
    ['EGeneral:Temporary lockout', /blocked all keys.*20 minutes/, true],
    ['EService:Unavailable', /not available right now/, true],
    ['EGeneral:Internal error', /not available right now/, true],
    ['EAuth:Account temporary disabled', /Sign in to Kraken/, false],
    ['ESomething:New', /rejected the request \(ESomething:New\)/, false],
  ])('says in plain words what %s means, and whether it passes by itself', async (error, words, passes) => {
    const failed = await client(() => ({ error: [error] }), `words${error.length}`).call('BalanceEx').catch((reason: unknown) => reason);
    expect((failed as Error).message).toMatch(words);
    expect(failed instanceof RetryLaterError).toBe(passes);
  });

  it('refuses to start without both secrets', () => {
    const kraken = fakeKraken();
    expect(() => createClient(kraken.context({ apiKey: 'onlyKey' }))).toThrow('required');
  });
});
