import { describe, expect, it } from 'vitest';
import { BASE_DELAY_MS, limitKey, LoginThrottle, MAX_ATTEMPTS, MAX_DELAY_MS, MAX_TRACKED_IPS, WINDOW_MS } from './throttle';

function setup() {
  const clock = { now: 1_000_000 };
  return { clock, throttle: new LoginThrottle(() => clock.now) };
}

describe('login throttle', () => {
  it('allows 5 attempts per IP in 15 minutes and blocks the 6th', () => {
    const { throttle } = setup();
    expect(MAX_ATTEMPTS).toBe(5);
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) expect(throttle.begin('1.1.1.1').allowed, `attempt ${attempt}`).toBe(true);
    const blocked = throttle.begin('1.1.1.1');
    expect(blocked).toEqual({ allowed: false, retryAfterMs: WINDOW_MS });
  });

  it('counts per IP', () => {
    const { throttle } = setup();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) throttle.begin('1.1.1.1');
    expect(throttle.begin('1.1.1.1').allowed).toBe(false);
    expect(throttle.begin('2.2.2.2').allowed).toBe(true);
  });

  it('lets the IP in again when the window is over, and reports the remaining time while blocked', () => {
    const { clock, throttle } = setup();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) throttle.begin('1.1.1.1');
    clock.now += 10 * 60_000;
    expect(throttle.begin('1.1.1.1')).toEqual({ allowed: false, retryAfterMs: 5 * 60_000 });
    clock.now += 5 * 60_000;
    expect(throttle.begin('1.1.1.1').allowed).toBe(true);
  });

  it('does not extend the window with blocked attempts', () => {
    const { clock, throttle } = setup();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) throttle.begin('1.1.1.1');
    clock.now += WINDOW_MS - 1000;
    for (let attempt = 0; attempt < 20; attempt += 1) throttle.begin('1.1.1.1');
    clock.now += 1000;
    expect(throttle.begin('1.1.1.1').allowed).toBe(true);
  });

  it('gives an IP its attempts back after a correct password', () => {
    const { throttle } = setup();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) throttle.begin('1.1.1.1');
    throttle.succeeded('1.1.1.1');
    expect(throttle.begin('1.1.1.1').allowed).toBe(true);
  });

  it('gives back a released attempt, once', () => {
    const { throttle } = setup();
    const attempts = Array.from({ length: MAX_ATTEMPTS }, () => throttle.begin('1.1.1.1'));
    expect(throttle.begin('1.1.1.1').allowed).toBe(false);
    for (const attempt of attempts) if (attempt.allowed) attempt.release();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) expect(throttle.begin('1.1.1.1').allowed, `attempt ${attempt}`).toBe(true);
    expect(throttle.begin('1.1.1.1').allowed).toBe(false);
  });

  it('does not give an attempt back to a newer window when the release comes after a rollover', () => {
    const { clock, throttle } = setup();
    const old = throttle.begin('1.1.1.1');
    clock.now += WINDOW_MS;
    // A new window opens and is used up completely.
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) expect(throttle.begin('1.1.1.1').allowed).toBe(true);
    if (old.allowed) old.release();
    expect(throttle.begin('1.1.1.1').allowed).toBe(false);
  });

  it('shares one limit between all addresses of an IPv6 /48 network, not between networks', () => {
    const { throttle } = setup();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) throttle.begin(`2001:db8:0:${attempt}::5`);
    expect(throttle.begin('2001:db8:0:ffff:aaaa:bbbb:cccc:dddd').allowed).toBe(false);
    expect(throttle.begin('2001:db9:0:1::1').allowed).toBe(true);
  });
});

describe('limitKey', () => {
  it('ignores the port some proxies add to the address: a new connection is not a new client', () => {
    expect(limitKey('203.0.113.7:50123')).toBe('203.0.113.7');
    expect(limitKey('[2001:db8:78::1]:50123')).toBe(limitKey('2001:db8:78::1'));
    expect(limitKey('[2001:db8:78::1]')).toBe('2001:db8:78::/48');
  });

  it('keeps IPv4, maps IPv4-in-IPv6 to IPv4 and cuts IPv6 to its /48 network in one spelling', () => {
    expect(limitKey('203.0.113.7')).toBe('203.0.113.7');
    expect(limitKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    // The same address in hexadecimal form, as some proxies write it.
    expect(limitKey('::ffff:cb00:7107')).toBe('203.0.113.7');
    expect(limitKey('0:0:0:0:0:FFFF:cb00:7107')).toBe('203.0.113.7');
    expect(limitKey('::ffff:cb00:7108')).toBe('203.0.113.8');
    // ... and with the dotted ending in any spelling; different addresses stay different.
    expect(limitKey('0:0:0:0:0:ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(limitKey('0000:0000:0000:0000:0000:FFFF:203.0.113.8')).toBe('203.0.113.8');
    expect(limitKey('::ffff:10.1.2.3')).toBe('10.1.2.3');
    const network = '2001:db8:0::/48';
    for (const ip of ['2001:db8:0:1::1', '2001:0db8:0000:0001:ffff:ffff:ffff:ffff', '2001:DB8:0:ffff:1:2:3:4', '2001:db8:0:1::1%eth0']) {
      expect(limitKey(ip), ip).toBe(network);
    }
    expect(limitKey('::1')).toBe('0:0:0::/48');
    expect(limitKey('2001:db8::')).toBe('2001:db8:0::/48');
    expect(limitKey('fe80::1')).toBe('fe80:0:0::/48');
  });
});

describe('global delay', () => {
  it('is 0 until a wrong password came in, then grows with each one and is capped at 5 seconds', () => {
    const { throttle } = setup();
    expect(throttle.delay()).toBe(0);
    const delays = Array.from({ length: 10 }, () => {
      throttle.failed();
      return throttle.delay();
    });
    expect(delays.slice(0, 5)).toEqual([BASE_DELAY_MS, 500, 1000, 2000, 4000]);
    expect(delays.slice(5)).toEqual(Array(5).fill(MAX_DELAY_MS));
    expect(MAX_DELAY_MS).toBe(5000);
  });

  it('starts over after a quiet period or a correct password', () => {
    const { clock, throttle } = setup();
    throttle.failed();
    throttle.failed();
    clock.now += WINDOW_MS;
    expect(throttle.delay()).toBe(0);
    throttle.failed();
    expect(throttle.delay()).toBe(BASE_DELAY_MS);
    throttle.failed();
    throttle.succeeded('1.1.1.1');
    expect(throttle.delay()).toBe(0);
  });

  it('never blocks anyone: after 100 wrong passwords a new IP is let in and the wait stays at 5 seconds', () => {
    const { throttle } = setup();
    for (let failure = 0; failure < 100; failure += 1) throttle.failed();
    expect(throttle.delay()).toBe(MAX_DELAY_MS);
    expect(throttle.begin('9.9.9.9').allowed).toBe(true);
  });
});

describe('memory', () => {
  it('keeps at most 10,000 IPs and forgets the oldest first', () => {
    const { throttle } = setup();
    const ipOf = (index: number) => `10.${index >> 8}.${index & 255}.1`;
    for (let index = 0; index < MAX_TRACKED_IPS + 500; index += 1) {
      // Every IP uses up its attempts, so a remembered IP shows up as blocked.
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) throttle.begin(ipOf(index));
    }
    expect(throttle.begin(ipOf(0)).allowed).toBe(true);
    expect(throttle.begin(ipOf(MAX_TRACKED_IPS + 499)).allowed).toBe(false);
  });
});
