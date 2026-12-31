// Logins waiting for their second factor (DESIGN.md 4). A correct password while two-factor login is on gives a random
// challenge instead of a session; only the code step with that challenge creates the session. Kept in memory only (a
// restart means entering the password again), stored by hash, valid for 5 minutes and for at most 3 wrong codes.
import { randomBytes } from 'node:crypto';
import { hashSessionId, isSessionId } from './sessions';

export const CHALLENGE_MS = 5 * 60_000;
const MAX_CODE_FAILURES = 3;
/** Only someone who knows the password can open one; the limit just keeps memory bounded. */
const MAX_OPEN = 20;

interface Challenge {
  expiresAt: number;
  failures: number;
  /** Password hash at the time of the password step: a password changed meanwhile (CLI) voids the challenge. */
  passwordHash: string;
}

/** The token looks like a session id and is kept like one. */
function key(token: string): string | null {
  return isSessionId(token) ? hashSessionId(token) : null;
}

export class LoginChallenges {
  private readonly open = new Map<string, Challenge>();

  constructor(private readonly now: () => number) {}

  /** Opens a challenge and returns its token (for the client). */
  create(passwordHash: string): string {
    const now = this.now();
    for (const [other, challenge] of this.open) if (challenge.expiresAt <= now) this.open.delete(other);
    // A Map keeps insertion order: the oldest goes first.
    while (this.open.size >= MAX_OPEN) this.open.delete(this.open.keys().next().value!);
    const token = randomBytes(32).toString('base64url');
    this.open.set(key(token)!, { expiresAt: now + CHALLENGE_MS, failures: 0, passwordHash });
    return token;
  }

  /** The open challenge of a token, or null (unknown, expired or used up). */
  find(token: string): Challenge | null {
    const id = key(token);
    const challenge = id === null ? undefined : this.open.get(id);
    if (!challenge) return null;
    if (challenge.expiresAt <= this.now()) {
      this.open.delete(id!);
      return null;
    }
    return challenge;
  }

  /** Records a wrong code; the third one ends the challenge. */
  failed(token: string): void {
    const challenge = this.find(token);
    if (challenge && ++challenge.failures >= MAX_CODE_FAILURES) this.end(token);
  }

  end(token: string): void {
    const id = key(token);
    if (id !== null) this.open.delete(id);
  }
}
