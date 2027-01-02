// Passkeys and the browser lock (DESIGN.md 4). A passkey logs in on its own: the device checks the fingerprint, the face or
// its code before it signs, so it stands for password and second factor together. Adding one needs the password again.
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { deletePasskey, findPasskey, insertPasskey, listPasskeys, usedPasskey } from '../db/repo/passkeys';
import { extendSession, findSession } from '../db/repo/sessions';
import { getSetting } from '../db/repo/settings';
import { defineRoute } from '../api/define';
import { PASSWORD_HASH_SETTING } from './cliPassword';
import type { LoginChecks } from './index';
import { isLockSeconds, lockSeconds, sessionLength, setLock } from './lock';
import { findSessionCookie, hashSessionId } from './sessions';
import { ALGORITHMS, browserName, CHALLENGE_MS, challengeOf, counterOf, PasskeyChallenges, readPublicKey, signatureFits } from './webauthn';

interface PasskeyRouteOptions {
  db: Db;
  config: Config;
  checks: LoginChecks;
}

/** Longest field of an answer: an RSA key or signature is far below it. */
const MAX_FIELD = 4096;
const MAX_PASSKEYS = 20;

/** The named base64url fields of a body as bytes, or null when one is missing or is something else. */
function fields<K extends string>(body: unknown, names: readonly K[]): Record<K, Buffer> | null {
  const given = (body ?? {}) as Record<string, unknown>;
  const read = {} as Record<K, Buffer>;
  for (const name of names) {
    const value = given[name];
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FIELD || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
    read[name] = Buffer.from(value, 'base64url');
  }
  return read;
}

export const passkeyRoutes: FastifyPluginAsync<PasskeyRouteOptions> = async (app, { db, config, checks }) => {
  const challenges = new PasskeyChallenges(() => config.now().getTime());
  const refuse = (reply: FastifyReply, status: number, error: string, message: string) => reply.code(status).send({ error, message });
  const demoRefusal = (reply: FastifyReply) => refuse(reply, 403, 'demo', 'This can\'t be changed in the demo.');
  const passwordHash = () => getSetting(db, PASSWORD_HASH_SETTING) ?? '';
  const signedIn = (request: FastifyRequest) => {
    const cookie = findSessionCookie(db, request);
    return cookie !== undefined && findSession(db, hashSessionId(cookie.id)) !== null;
  };

  defineRoute(app, 'security', async () => ({
    passkeys: listPasskeys(db).map(({ id, name, host, createdAt, lastUsedAt }) => ({ id, name, host, createdAt, lastUsedAt })),
    lockSeconds: lockSeconds(db),
  }));

  defineRoute(app, 'setLock', async (request, reply) => {
    if (config.demo) return demoRefusal(reply);
    const seconds = request.body?.seconds;
    if (seconds !== null && !isLockSeconds(seconds)) return refuse(reply, 400, 'bad_request', 'Pick one of the offered times');
    setLock(db, seconds, config.now());
    // A longer time counts for this browser at once, also when it is closed right now.
    const cookie = findSessionCookie(db, request);
    if (cookie) extendSession(db, hashSessionId(cookie.id), new Date(config.now().getTime() + sessionLength(db, request.headers['user-agent'])).toISOString());
    return { ok: true };
  });

  defineRoute(app, 'startPasskey', async (request, reply) => {
    if (config.demo) return demoRefusal(reply);
    const checked = await checks.password(request, reply, request.body?.password, 400);
    if (!checked) return reply;
    checked.release();
    const passkeys = listPasskeys(db);
    if (passkeys.length >= MAX_PASSKEYS) return refuse(reply, 409, 'too_many', `You can have up to ${MAX_PASSKEYS} passkeys. Remove one first.`);
    return {
      options: {
        challenge: challenges.create('add', checked.stored),
        rp: { id: request.hostname, name: 'WealthView' },
        // One user, the same everywhere.
        user: { id: Buffer.from('wealthview').toString('base64url'), name: 'WealthView', displayName: 'WealthView' },
        pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: 'public-key' as const, alg })),
        excludeCredentials: passkeys.filter(({ host }) => host === request.hostname).map(({ id }) => ({ type: 'public-key' as const, id })),
        authenticatorSelection: { residentKey: 'required' as const, userVerification: 'required' as const },
        attestation: 'none' as const,
        timeout: CHALLENGE_MS,
      },
    };
  });

  defineRoute(app, 'addPasskey', async (request, reply) => {
    if (config.demo) return demoRefusal(reply);
    const given = fields(request.body, ['id', 'clientDataJSON', 'authenticatorData', 'publicKey']);
    if (!given) return refuse(reply, 400, 'bad_request', 'The answer of the browser is incomplete');
    const host = request.hostname;
    const challenge = challengeOf(given.clientDataJSON, 'webauthn.create', host);
    const counter = counterOf(given.authenticatorData, host);
    if (challenge === null || counter === null || !readPublicKey(given.publicKey)) return refuse(reply, 400, 'passkey_refused', 'This device\'s passkey can\'t be used here.');
    const outcome = db
      .transaction(() => {
        if (!signedIn(request)) return 'logged_out' as const;
        // The challenge is the proof that the password was just entered, and ends with that password.
        if (!challenges.use(challenge, 'add', passwordHash())) return 'expired' as const;
        const now = config.now().toISOString();
        return insertPasskey(db, { id: given.id.toString('base64url'), host, publicKey: given.publicKey, counter, name: browserName(request.headers['user-agent']), createdAt: now, lastUsedAt: null });
      })
      .immediate();
    if (outcome === 'logged_out') return refuse(reply, 401, 'unauthorized', 'Login required');
    if (outcome === 'expired') return refuse(reply, 400, 'expired', 'That took too long. Please try again.');
    if (!outcome) return refuse(reply, 409, 'known', 'This passkey is already added.');
    request.log.info('passkey added');
    return { ok: true };
  });

  defineRoute(app, 'deletePasskey', async (request, reply) => {
    if (config.demo) return demoRefusal(reply);
    const id = request.body?.id;
    if (typeof id !== 'string' || !deletePasskey(db, id)) return refuse(reply, 404, 'not_found', 'This passkey is already gone.');
    request.log.info('passkey removed');
    return { ok: true };
  });

  defineRoute(app, 'passkeyLoginStart', async (request) => ({
    options: { challenge: challenges.create('login', passwordHash()), rpId: request.hostname, userVerification: 'required' as const, timeout: CHALLENGE_MS },
  }));

  defineRoute(app, 'passkeyLogin', async (request, reply) => {
    const given = fields(request.body, ['id', 'clientDataJSON', 'authenticatorData', 'signature']);
    if (!given) return refuse(reply, 400, 'bad_request', 'The answer of the browser is incomplete');
    const attempt = await checks.attempt(request, reply);
    if (!attempt) return reply;
    const host = request.hostname;
    const challenge = challengeOf(given.clientDataJSON, 'webauthn.get', host);
    const counter = counterOf(given.authenticatorData, host);
    const outcome = db
      .transaction(() => {
        const passkey = findPasskey(db, given.id.toString('base64url'));
        if (!passkey || passkey.host !== host) return 'unknown' as const;
        if (challenge === null || counter === null || !signatureFits(passkey.publicKey, given.authenticatorData, given.clientDataJSON, given.signature)) return 'wrong' as const;
        if (!challenges.use(challenge, 'login', passwordHash())) return 'expired' as const;
        // A counter that does not go up: someone copied the key of a device that counts.
        if ((counter > 0 || passkey.counter > 0) && counter <= passkey.counter) return 'wrong' as const;
        usedPasskey(db, passkey.id, counter, config.now().toISOString());
        return 'ok' as const;
      })
      .immediate();
    if (outcome === 'ok') return checks.logIn(request, reply);
    if (outcome === 'expired') return refuse(reply, 401, 'expired', 'That took too long. Please try again.');
    checks.failed(request, 'passkey login failed');
    return refuse(reply, 401, 'invalid_passkey', outcome === 'unknown' ? 'This passkey was removed from WealthView. Log in with your password.' : 'The passkey was not accepted. Log in with your password.');
  });
};
