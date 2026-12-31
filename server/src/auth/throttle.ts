// Login throttle (DESIGN.md 4): at most 5 attempts per 15 minutes per IP, plus one global delay that every login attempt
// waits for while wrong passwords came in recently. It grows with each wrong password up to 5 seconds and is also paid by a
// correct password, so guessing cannot be sped up by watching for a fast answer. It never blocks anyone: the delay is at
// most 5 seconds and only there while someone is guessing (plus the short queue of password checks, see password.ts).

export const MAX_ATTEMPTS = 5;
export const WINDOW_MS = 15 * 60_000;
export const BASE_DELAY_MS = 250;
export const MAX_DELAY_MS = 5000;
export const MAX_TRACKED_IPS = 10_000;
/**
 * Wrong second factors (app codes and recovery codes) from all IPs together: after this many in an hour, codes are not
 * checked until the hour is over. Whoever sends them knows the password, so per-IP limits alone are not enough against
 * many addresses. Wrong codes count per password hash: a new password (CLI) starts with a clean count, so the owner gets
 * in again at once by changing it, which also voids the attacker's open logins.
 */
export const MAX_CODE_FAILURES_PER_HOUR = 10;
const HOUR_MS = 60 * 60_000;

/** `release` gives the attempt back (for a login dropped before its password was checked); it only touches the window the attempt was counted in. */
export type Attempt = { allowed: true; release(): void } | { allowed: false; retryAfterMs: number };

/**
 * Key of the per-IP limit. An IPv6 network of /48 is one customer (a free tunnel gives 65,536 /64 networks, one VPS 2^64
 * addresses), so all of its addresses share one limit. IPv4-mapped IPv6 addresses count as the IPv4 address.
 */
export function limitKey(address: string): string {
  // Some proxies add the port, which is another one for every connection: 203.0.113.7:50123, [2001:db8::1]:50123.
  const ip = address.replace(/^\[(.*)\](:\d+)?$/, '$1').replace(/^([\d.]+):\d+$/, '$1');
  if (!ip.includes(':')) return ip;
  // A dotted IPv4 ending (::ffff:203.0.113.7) is the same as two hexadecimal groups (::ffff:cb00:7107).
  const hexEnding = (_: string, a: string, b: string, c: string, d: string) => `${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}`;
  const text = ip.split('%')[0]!.toLowerCase().replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, hexEnding);
  const [head = '', tail] = text.split('::');
  const first = head === '' ? [] : head.split(':');
  const last = tail === undefined || tail === '' ? [] : tail.split(':');
  const filler = tail === undefined ? [] : Array<string>(Math.max(0, 8 - first.length - last.length)).fill('0');
  const groups = [...first, ...filler, ...last].map((group) => Number.parseInt(group || '0', 16));
  // The same IPv4-mapped address in hexadecimal form (::ffff:cb00:7107).
  if (groups.length === 8 && groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 255, groups[7]! >> 8, groups[7]! & 255].join('.');
  }
  return `${groups.slice(0, 3).map((group) => group.toString(16)).join(':')}::/48`;
}

export class LoginThrottle {
  private readonly perIp = new Map<string, { count: number; windowStart: number }>();
  private recentFailures = 0;
  private lastFailure = 0;
  /** Wrong second factors of the last hour, oldest first, with the password hash they were sent under. */
  private codeFailures: { time: number; passwordHash: string }[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Counts an attempt before the password is checked, so parallel requests cannot get more than the limit.
   * A blocked attempt is not counted and does not extend the window.
   */
  begin(ip: string): Attempt {
    const key = limitKey(ip);
    const now = this.now();
    let entry = this.perIp.get(key);
    if (!entry || now - entry.windowStart >= WINDOW_MS) {
      this.remember(key, now);
      entry = { count: 0, windowStart: now };
      this.perIp.set(key, entry);
    }
    if (entry.count >= MAX_ATTEMPTS) return { allowed: false, retryAfterMs: entry.windowStart + WINDOW_MS - now };
    const counted = entry;
    counted.count += 1;
    return {
      allowed: true,
      release: () => {
        if (counted.count > 0) counted.count -= 1;
      },
    };
  }

  /** How long every attempt waits before its password is checked (milliseconds); 0 while nobody guessed recently. */
  delay(): number {
    if (this.recentFailures === 0 || this.now() - this.lastFailure >= WINDOW_MS) return 0;
    return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (this.recentFailures - 1));
  }

  /** Records a wrong password. */
  failed(): void {
    const now = this.now();
    if (now - this.lastFailure >= WINDOW_MS) this.recentFailures = 0;
    this.lastFailure = now;
    this.recentFailures += 1;
  }

  /** A correct password gives this IP its attempts back and clears the global delay. */
  succeeded(ip: string): void {
    this.perIp.delete(limitKey(ip));
    this.recentFailures = 0;
  }

  /** Records a wrong second factor sent after the password with this hash (for the cap MAX_CODE_FAILURES_PER_HOUR). */
  codeFailed(passwordHash: string): void {
    this.dropOldCodeFailures();
    this.codeFailures.push({ time: this.now(), passwordHash });
  }

  /** How long codes are not checked under this password hash (milliseconds); 0 while below the cap this hour. */
  codesBlockedMs(passwordHash: string): number {
    this.dropOldCodeFailures();
    const times = this.codeFailures.filter((failure) => failure.passwordHash === passwordHash).map((failure) => failure.time);
    if (times.length < MAX_CODE_FAILURES_PER_HOUR) return 0;
    return times[times.length - MAX_CODE_FAILURES_PER_HOUR]! + HOUR_MS - this.now();
  }

  private dropOldCodeFailures(): void {
    const now = this.now();
    this.codeFailures = this.codeFailures.filter((failure) => now - failure.time < HOUR_MS);
  }

  /** Makes room for a new key: expired entries go first, then the oldest ones (a Map keeps insertion order). */
  private remember(key: string, now: number): void {
    this.perIp.delete(key);
    if (this.perIp.size < MAX_TRACKED_IPS) return;
    for (const [other, entry] of this.perIp) if (now - entry.windowStart >= WINDOW_MS) this.perIp.delete(other);
    for (const other of this.perIp.keys()) {
      if (this.perIp.size < MAX_TRACKED_IPS) break;
      this.perIp.delete(other);
    }
  }
}
