// Settings routes of two-factor login (DESIGN.md 4): status, start, confirm, disable. They need a session (auth plugin).
// Errors here are 401 only when the session itself is gone (the web app then shows the login). Demo mode shows a secret
// but changes nothing.
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { countRecoveryCodes, deleteTwoFactor } from '../db/repo/twoFactor';
import { deleteOtherSessions, findSession } from '../db/repo/sessions';
import { getSetting } from '../db/repo/settings';
import { defineRoute } from '../api/define';
import type { MasterKey } from '../secrets/index';
import { PASSWORD_HASH_SETTING } from './cliPassword';
import type { LoginChecks } from './index';
import { findSessionCookie, hashSessionId } from './sessions';
import { confirmEnrolment, isCode, isTwoFactorOn, startEnrolment, UNREADABLE_SECRET, useSecondFactor } from './twoFactor';

interface TwoFactorRouteOptions {
  db: Db;
  config: Config;
  masterKey: MasterKey | null;
  /** Password and code checks of the auth plugin: disabling counts like a login in the login throttle. */
  checks: LoginChecks;
}

function refuse(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.code(status).send({ error, message });
}

export const twoFactorRoutes: FastifyPluginAsync<TwoFactorRouteOptions> = async (app, { db, config, masterKey, checks }) => {
  const demoRefusal = (reply: FastifyReply) => refuse(reply, 403, 'demo', 'The demo does not switch two-factor login on or off.');
  const loggedOut = (reply: FastifyReply) => refuse(reply, 401, 'unauthorized', 'Login required');
  const ownSession = (request: FastifyRequest) => {
    const cookie = findSessionCookie(db, request);
    return cookie ? hashSessionId(cookie.id) : null;
  };
  /**
   * Inside a write transaction: true if the request's session still exists. It was checked when the request came in, but
   * a password change or another tab may have ended it while this request waited.
   */
  const sessionAlive = (request: FastifyRequest) => {
    const own = ownSession(request);
    return own !== null && findSession(db, own) !== null;
  };

  defineRoute(app, 'twoFactor', async () => {
    const enabled = isTwoFactorOn(db);
    return { enabled, recoveryCodesLeft: enabled ? countRecoveryCodes(db) : 0, available: masterKey !== null };
  });

  defineRoute(app, 'startTwoFactor', async (request, reply) => {
    if (!masterKey) return refuse(reply, 409, 'no_master_key', 'The server has no master key (WV_MASTER_KEY_FILE), so it cannot store the secret.');
    const outcome = db
      .transaction(() => {
        if (!sessionAlive(request)) return 'logged_out' as const;
        if (isTwoFactorOn(db)) return 'already_on' as const;
        // The demo shows a real secret and QR code, but stores nothing.
        return startEnrolment(db, masterKey, config.now(), !config.demo);
      })
      .immediate();
    if (outcome === 'logged_out') return loggedOut(reply);
    if (outcome === 'already_on') return refuse(reply, 409, 'already_on', 'Two-factor login is already on. Switch it off first.');
    return outcome;
  });

  defineRoute(app, 'confirmTwoFactor', async (request, reply) => {
    if (config.demo) return demoRefusal(reply);
    const { code, secret } = request.body ?? {};
    if (!isCode(code) || typeof secret !== 'string') return refuse(reply, 400, 'bad_request', 'The secret and a code are required');
    if (!masterKey) return refuse(reply, 409, 'no_master_key', 'The server has no master key (WV_MASTER_KEY_FILE).');
    if (isTwoFactorOn(db)) return refuse(reply, 409, 'already_on', 'Two-factor login is already on.');
    const outcome = db
      .transaction(() => {
        if (!sessionAlive(request)) return 'logged_out' as const;
        const result = confirmEnrolment(db, masterKey, secret, code, config.now());
        // A change of the login rules logs every other device out.
        if (Array.isArray(result)) deleteOtherSessions(db, ownSession(request));
        return result;
      })
      .immediate();
    if (outcome === 'logged_out') return loggedOut(reply);
    if (outcome === 'replaced') return refuse(reply, 409, 'setup_replaced', 'This key is no longer waiting: setup was started again elsewhere. Cancel and set up again.');
    if (outcome === 'wrong_code') return refuse(reply, 400, 'invalid_code', 'Wrong code. Check the time on the phone and try the next code.');
    request.log.info('two-factor login switched on');
    return { recoveryCodes: outcome };
  });

  defineRoute(app, 'disableTwoFactor', async (request, reply) => {
    if (config.demo) return demoRefusal(reply);
    const { password, code } = request.body ?? {};
    if (typeof password !== 'string' || !isCode(code)) return refuse(reply, 400, 'bad_request', 'The password and a code are required');
    if (!isTwoFactorOn(db)) return refuse(reply, 409, 'not_on', 'Two-factor login is off.');
    const checked = await checks.password(request, reply, password, 400);
    if (!checked) return reply;
    // Nothing waits from here to the answer, so the cap on wrong codes also holds for parallel requests.
    const outcome = db
      .transaction(() => {
        if (!sessionAlive(request)) return 'logged_out' as const;
        // The password was replaced (CLI) while it was being checked.
        if (getSetting(db, PASSWORD_HASH_SETTING) !== checked.stored) return 'wrong_password' as const;
        // Switched off meanwhile (another tab, CLI): nothing to check, so no wrong code.
        if (!isTwoFactorOn(db)) return 'not_on' as const;
        if (checks.codesBlocked(request, reply, checked.stored)) return 'blocked' as const;
        const result = useSecondFactor(db, masterKey, code, config.now());
        if (result !== 'ok') return result;
        deleteTwoFactor(db);
        deleteOtherSessions(db, ownSession(request));
        return 'off' as const;
      })
      .immediate();
    if (outcome === 'logged_out') return loggedOut(reply);
    if (outcome === 'wrong_password') return refuse(reply, 400, 'invalid_password', 'Wrong password');
    // Nothing was checked: the attempt is given back.
    if (outcome === 'blocked' || outcome === 'not_on' || outcome === 'unreadable') checked.release();
    if (outcome === 'blocked') return reply;
    if (outcome === 'not_on') return refuse(reply, 409, 'not_on', 'Two-factor login is off.');
    if (outcome === 'unreadable') return reply.code(400).send(UNREADABLE_SECRET);
    if (outcome === 'wrong') {
      checks.codeFailed(request, checked.stored);
      return refuse(reply, 400, 'invalid_code', 'Wrong code');
    }
    request.log.info('two-factor login switched off');
    return { ok: true };
  });
};
