import { describe, expect, it, vi } from 'vitest';
import { getEventListeners } from 'node:events';
import { answersBeforeSilence, BadAnswerError, BlockedHostError, createHttp, HttpError, realClock, type Clock } from './index';
import { fakeClock } from './testing';

type Handler = (url: URL, init: RequestInit) => Response;

function fakeFetch(handler: Handler, clock: Clock) {
  const calls: { url: string; time: number }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url: url.toString(), time: clock.now() });
    return handler(url, init ?? {});
  }) as typeof fetch;
  return { impl, calls };
}

function setup(handler: Handler, extra: Partial<Parameters<typeof createHttp>[0]> = {}) {
  const clock = fakeClock();
  const fetch = fakeFetch(handler, clock);
  const http = createHttp({ allowedHosts: ['api.example.com'], fetch: fetch.impl, clock, ...extra });
  return { http, clock, calls: fetch.calls };
}

const ok = () => new Response('{"ok":true}', { status: 200 });

describe('RateLimitedHttp', () => {
  it('keeps the request rate within the token bucket', async () => {
    const { http, calls } = setup(ok);
    http.configure('api.example.com', { capacity: 2, refillPerSec: 0.5 });
    for (let i = 0; i < 6; i++) await http.request('https://api.example.com/x');
    expect(calls.map((call) => call.time)).toEqual([0, 0, 2000, 4000, 6000, 8000]);
  });

  it('charges the request cost and serves concurrent callers in order', async () => {
    const { http, calls } = setup(ok);
    http.configure('history', { capacity: 15, refillPerSec: 0.33 });
    await Promise.all(Array.from({ length: 5 }, () => http.request('https://api.example.com/h', { bucket: 'history', cost: 4 })));
    const times = calls.map((call) => call.time);
    expect(times.slice(0, 3)).toEqual([0, 0, 0]);
    // 15 - 12 = 3 tokens left, the 4th call waits for 1 token at 0.33/s.
    expect(times[3]).toBeGreaterThanOrEqual(3000);
    expect(times[4]! - times[3]!).toBeGreaterThanOrEqual(12_000);
  });

  it('retries 429 honoring Retry-After in seconds and milliseconds', async () => {
    let count = 0;
    const handler = () => (++count === 1 ? new Response('', { status: 429, headers: { 'retry-after': '7' } }) : ok());
    const { http, clock } = setup(handler, { defaultLimit: { capacity: 10, refillPerSec: 10 } });
    expect((await http.request('https://api.example.com/x')).status).toBe(200);
    expect(clock.sleeps).toContain(7000);

    count = 0;
    const second = setup(handler, { defaultLimit: { capacity: 10, refillPerSec: 10 } });
    second.http.configure('api.example.com', { capacity: 10, refillPerSec: 10, retryAfterUnit: 'milliseconds' });
    await second.http.request('https://api.example.com/x');
    expect(second.clock.sleeps).toContain(7);
  });

  it('backs off exponentially on 5xx and stops after 5 retries', async () => {
    const { http, clock, calls } = setup(() => new Response('down', { status: 503 }), {
      defaultLimit: { capacity: 100, refillPerSec: 100 },
    });
    const response = await http.request('https://api.example.com/x');
    expect(response.status).toBe(503);
    expect(calls).toHaveLength(6);
    expect(clock.sleeps).toEqual([1000, 2000, 4000, 8000, 16000]);
    await expect(http.json('https://api.example.com/x')).rejects.toBeInstanceOf(HttpError);
  });

  it('tells a host that never answered from one that answered with an error, broke off or answered once', async () => {
    const caught = async (handler: Handler, init = {}) => {
      const { http, calls } = setup(handler, { defaultLimit: { capacity: 100, refillPerSec: 100 } });
      const error: unknown = await http.json('https://api.example.com/x', init).catch((reason: unknown) => reason);
      return { error, calls };
    };
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const fail = (error: Error) => () => {
      throw error;
    };
    const silent = await caught(fail(timeout));
    expect(silent.calls).toHaveLength(6);
    expect(silent.error).toBe(timeout); // the error itself stays what it was
    expect(answersBeforeSilence(silent.error)).toBe(0);
    expect(answersBeforeSilence((await caught(fail(new TypeError('fetch failed')))).error)).toBe(0);

    expect(answersBeforeSilence((await caught(() => new Response('down', { status: 503 }))).error)).toBeNull();
    expect(answersBeforeSilence((await caught(() => new Response('not json'))).error)).toBeNull();
    // The connection drops while the body is read: the host did answer.
    const dropped = await caught(() => new Response(new ReadableStream({ start: (body) => body.error(new TypeError('terminated')) })));
    expect(dropped.error).toBeInstanceOf(BadAnswerError);
    expect(answersBeforeSilence(dropped.error)).toBeNull();
    // One 503 between the lost connections is an answer.
    let tries = 0;
    const mixed = await caught(() => {
      if (++tries === 2) return new Response('down', { status: 503 });
      throw new TypeError('fetch failed');
    });
    expect(tries).toBe(6);
    expect(answersBeforeSilence(mixed.error)).toBeNull();
    // A redirect is an answer too, also when the page it leads to never comes.
    const redirected = await caught((url) => {
      if (url.pathname === '/x') return new Response('', { status: 302, headers: { location: '/y' } });
      throw new TypeError('fetch failed');
    });
    expect(answersBeforeSilence(redirected.error)).toBeNull();
    // A request stopped by its caller says nothing about the host.
    expect(answersBeforeSilence((await caught(fail(new TypeError('fetch failed')), { signal: AbortSignal.abort() })).error)).toBeNull();
    expect(answersBeforeSilence((await caught(() => new Response('', { status: 302, headers: { location: 'https://evil.example.net/' } }))).error)).toBeNull();
  });

  it('counts the answers of the host, so two silent requests tell whether it answered in between', async () => {
    const { http } = setup((url) => {
      if (url.pathname === '/hangs') throw new TypeError('fetch failed');
      return new Response('{}', { status: url.pathname === '/broken' ? 400 : 200 });
    }, { defaultLimit: { capacity: 100, refillPerSec: 100 } });
    const silence = async () => answersBeforeSilence(await http.json('https://api.example.com/hangs').catch((reason: unknown) => reason));
    expect([await silence(), await silence()]).toEqual([0, 0]);
    await http.json('https://api.example.com/x');
    expect(await silence()).toBe(1);
    await http.json('https://api.example.com/broken').catch(() => {});
    expect(await silence()).toBe(2);
  });

  it('blocks hosts that are not on the allowlist without calling them', async () => {
    const { http, calls } = setup(ok);
    await expect(http.request('https://evil.example.org/x')).rejects.toBeInstanceOf(BlockedHostError);
    await expect(http.request('file:///etc/passwd')).rejects.toBeInstanceOf(BlockedHostError);
    expect(calls).toHaveLength(0);
  });

  it('refuses redirects to another host and follows same-host redirects', async () => {
    const { http } = setup((url) => {
      if (url.pathname === '/away') return new Response('', { status: 302, headers: { location: 'https://evil.example.org/' } });
      if (url.pathname === '/move') return new Response('', { status: 301, headers: { location: '/moved' } });
      return ok();
    });
    await expect(http.request('https://api.example.com/away')).rejects.toThrow(/another host/);
    expect((await http.request('https://api.example.com/move')).status).toBe(200);
  });

  it('calls prepare before every attempt so signed requests get a fresh nonce', async () => {
    let count = 0;
    const seen: string[] = [];
    const { http } = setup((_url, init) => {
      seen.push(String((init.headers as Record<string, string>)['api-nonce']));
      return ++count < 3 ? new Response('', { status: 503 }) : ok();
    }, { defaultLimit: { capacity: 10, refillPerSec: 10 } });
    let nonce = 0;
    await http.request('https://api.example.com/private', { method: 'POST', prepare: () => ({ headers: { 'api-nonce': String(++nonce) }, body: 'x' }) });
    expect(seen).toEqual(['1', '2', '3']);
  });

  it('refuses redirects of signed requests and charges every redirect hop', async () => {
    const redirects: Response[] = [];
    const { http, calls } = setup((url) => {
      if (url.pathname === '/moved') return ok();
      const response = new Response('redirect body', { status: 302, headers: { location: '/moved' } });
      redirects.push(response);
      return response;
    });
    await expect(http.request('https://api.example.com/x', { prepare: () => ({}) })).rejects.toThrow(/signed request/);
    // The refused redirect's body was released.
    expect(redirects[0]!.bodyUsed).toBe(true);
    http.configure('api.example.com', { capacity: 1, refillPerSec: 1 });
    await http.request('https://api.example.com/x');
    // The hop to /moved waited for a second token.
    expect(calls.at(-1)!.time - calls.at(-2)!.time).toBeGreaterThanOrEqual(1000);
  });

  it('refuses a malformed redirect without retrying and releases its body', async () => {
    const responses: Response[] = [];
    const { http, calls } = setup(() => {
      const response = new Response('body', { status: 302, headers: { location: 'http://[bad' } });
      responses.push(response);
      return response;
    });
    await expect(http.request('https://api.example.com/x')).rejects.toBeInstanceOf(BlockedHostError);
    await expect(http.request('https://api.example.com/x')).rejects.toThrow(/Malformed redirect/);
    expect(calls).toHaveLength(2);
    expect(responses.every((response) => response.bodyUsed)).toBe(true);
  });

  it('follows a 303 redirect with GET and no body', async () => {
    const methods: string[] = [];
    const { http } = setup((url, init) => {
      methods.push(`${init.method} ${init.body ?? ''}`);
      return url.pathname === '/done' ? ok() : new Response('', { status: 303, headers: { location: '/done' } });
    }, { defaultLimit: { capacity: 10, refillPerSec: 10 } });
    await http.request('https://api.example.com/form', { method: 'POST', body: '{"a":1}' });
    expect(methods).toEqual(['POST {"a":1}', 'GET ']);
  });

  it('honors maxRetries per request', async () => {
    const { http, calls } = setup(() => new Response('', { status: 503 }), { defaultLimit: { capacity: 10, refillPerSec: 10 } });
    expect((await http.request('https://api.example.com/x', { maxRetries: 0 })).status).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it('pauses the whole bucket on Retry-After and does not wait for very long ones', async () => {
    let count = 0;
    const { http, calls } = setup(() => (++count === 1 ? new Response('', { status: 429, headers: { 'retry-after': '10' } }) : ok()), {
      defaultLimit: { capacity: 10, refillPerSec: 10 },
    });
    expect((await http.request('https://api.example.com/a', { maxRetries: 0 })).status).toBe(429);
    // Another caller of the same bucket waits for the pause.
    await http.request('https://api.example.com/b');
    expect(calls[1]!.time).toBeGreaterThanOrEqual(10_000);

    let longCount = 0;
    const long = setup(() => (++longCount === 1 ? new Response('', { status: 429, headers: { 'retry-after': '86400' } }) : ok()));
    expect((await long.http.request('https://api.example.com/x')).status).toBe(429);
    expect(long.calls).toHaveLength(1);
    // Until the day is over the host is not called again: the answer is a local 429 with the time left.
    const local = await long.http.request('https://api.example.com/y', { bucket: 'other' });
    expect([local.status, local.headers.get('retry-after'), long.calls.length]).toEqual([429, '86400', 1]);
    await long.clock.sleep(86_400_000);
    expect((await long.http.request('https://api.example.com/y')).status).toBe(200);
  });

  it('a pause that begins while a call waits for its token holds that call too; callers that handle refusals get the local 429 at once', async () => {
    // A clock whose waits end only when the test says so, so the order of events is exact.
    let now = 0;
    const gates: (() => void)[] = [];
    const gated: Clock = { now: () => now, sleep: (ms) => new Promise((resolve) => gates.push(() => ((now += ms), resolve()))) };
    const { http, calls } = setup((url) => (url.pathname === '/banned' ? new Response('', { status: 418, headers: { 'retry-after': '3600' } }) : ok()), {
      defaultLimit: { capacity: 1, refillPerSec: 0.5 },
      clock: gated,
    });
    http.configure('slow', { capacity: 1, refillPerSec: 0.5 });
    await http.request('https://api.example.com/warm', { bucket: 'slow' });
    // The second call of "slow" waits 2 s for its token; meanwhile another bucket gets a one-hour ban.
    const waiting = http.request('https://api.example.com/later', { bucket: 'slow' });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    expect((await http.request('https://api.example.com/banned', { bucket: 'other' })).status).toBe(418);
    gates.shift()!();
    expect((await waiting).status).toBe(429);
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(['/warm', '/banned']);
    // A short pause is waited out by normal callers, but a caller with maxRetries 0 hears of it at once.
    let count = 0;
    const short = setup(() => (++count === 1 ? new Response('', { status: 429, headers: { 'retry-after': '60' } }) : ok()));
    await short.http.request('https://api.example.com/a', { maxRetries: 0 });
    const own = await short.http.request('https://api.example.com/b', { maxRetries: 0, bucket: 'esplora' });
    expect([own.status, own.headers.get('retry-after'), short.calls.length]).toEqual([429, '60', 1]);
    // A huge Retry-After is kept for at most 3 days.
    count = 0;
    const huge = setup(() => (++count === 1 ? new Response('', { status: 418, headers: { 'retry-after': '999999999' } }) : ok()));
    await huge.http.request('https://api.example.com/a');
    expect((await huge.http.request('https://api.example.com/b')).headers.get('retry-after')).toBe(String(3 * 24 * 3600));
  });

  it('a 418 ban or a 429 rests every bucket of the host, not only the one that got it', async () => {
    let count = 0;
    const { http, calls, clock } = setup(() => (++count === 1 ? new Response('', { status: 418, headers: { 'retry-after': '120' } }) : ok()), {
      defaultLimit: { capacity: 10, refillPerSec: 10 },
    });
    expect((await http.request('https://api.example.com/a', { bucket: 'sync' })).status).toBe(418);
    expect(calls).toHaveLength(1);
    // A call of another bucket (e.g. the price service on the same host) waits for the ban to end.
    await http.request('https://api.example.com/b', { bucket: 'prices' });
    expect(calls[1]!.time).toBeGreaterThanOrEqual(120_000);
    expect(clock.now()).toBeGreaterThanOrEqual(120_000);
  });

  it('keeps the bucket state when configured again with the same limit', async () => {
    const { http, calls } = setup(ok);
    http.configure('api.example.com', { capacity: 1, refillPerSec: 0.5 });
    await http.request('https://api.example.com/x');
    http.configure('api.example.com', { capacity: 1, refillPerSec: 0.5 });
    await http.request('https://api.example.com/x');
    expect(calls[1]!.time).toBe(2000);
  });

  it('allows plain http only for self-hosted hosts', async () => {
    const { http } = setup(ok, { plainHttpHosts: ['192.168.1.10:3002'] });
    await expect(http.request('http://api.example.com/x')).rejects.toThrow(/Plain http/);
    expect((await http.request('http://192.168.1.10:3002/api/blocks/tip/height')).status).toBe(200);
  });

  it('parses JSON and redacts keys in error messages', async () => {
    const { http } = setup((url) => (url.pathname === '/bad' ? new Response('no', { status: 400 }) : ok()));
    expect(await http.json('https://api.example.com/x')).toEqual({ ok: true });
    const error = await http.json('https://api.example.com/bad?apikey=SECRET123').catch((caught: Error) => caught);
    expect(String(error)).not.toContain('SECRET123');
  });

  it('stops reading an answer that is larger than allowed, also one that says nothing about its size', async () => {
    let sent = 0;
    const endless = () => new Response(new ReadableStream({ pull: (controller) => (++sent > 50 ? controller.close() : controller.enqueue(new Uint8Array(1024 * 1024).fill(32))) }));
    const { http } = setup(endless);
    await expect(http.json('https://api.example.com/x')).rejects.toThrow('larger than');
    expect(sent).toBeLessThan(40);
    sent = 0;
    const response = await http.request('https://api.example.com/x', { maxBytes: 3 * 1024 * 1024 });
    await expect(response.arrayBuffer()).rejects.toThrow('larger than');
    expect(sent).toBeLessThan(10);
    sent = 0;
    expect((await (await http.request('https://api.example.com/x', { maxBytes: 60 * 1024 * 1024 })).arrayBuffer()).byteLength).toBe(50 * 1024 * 1024);
  });

  it('real clock: sleeping leaves no abort listeners on a long-lived signal', async () => {
    const controller = new AbortController();
    for (let i = 0; i < 20; i++) await realClock.sleep(1, controller.signal);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    controller.abort();
    await expect(realClock.sleep(1000, controller.signal)).rejects.toThrow();
  });
});
