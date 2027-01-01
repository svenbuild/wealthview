// What another service on the user's own server may read: the bookings of one bank account (WV_FEED_ACCOUNT,
// WV_FEED_KEY_FILE) and the plan (WV_PLAN_FEED_KEY_FILE). Read-only, each with its own key, and nothing else of the
// wealth. Never over the public address.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AccountFeedResponse, PlanFeedResponse, PlanResponse } from '@wealthview/shared';
import { dayOfId, START_ID } from '../../connectors/raiffeisen/bookings';
import type { Db } from '../../db/db';
import { listAccounts } from '../../db/repo/accounts';
import { latestSnapshots } from '../../db/repo/snapshots';
import { getSyncState, listSources } from '../../db/repo/sources';
import { buildPlan, SALARY } from '../../plan/plan';
import { reconcile } from '../../sync/reconcile';
import { engineEntries } from '../../sync/recompute';
import { RequestError } from '../../sync/index';
import { defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';
import { isDay } from './portfolio';

const CURRENCY = 'CHF';
/** Shorter keys can be guessed. */
const MIN_KEY_LENGTH = 32;

const hash = (text: string) => createHash('sha256').update(text).digest();

/** The key as `Authorization: Bearer <key>`. */
function hasKey(request: FastifyRequest, keyFile: string): boolean {
  const key = readFileSync(keyFile, 'utf8').trim();
  if (key.length < MIN_KEY_LENGTH) throw new Error(`The key in ${keyFile} needs at least ${MIN_KEY_LENGTH} characters`);
  return timingSafeEqual(hash(request.headers.authorization ?? ''), hash(`Bearer ${key}`));
}

/** What comes in from outside passes a proxy, which names the caller it speaks for, or itself. */
const isForwarded = ({ headers }: FastifyRequest) => Object.keys(headers).some((name) => name.startsWith('x-forwarded-') || ['forwarded', 'x-real-ip', 'cf-connecting-ip', 'via'].includes(name));

function accountFeed(db: Db, name: string, from: string): AccountFeedResponse {
  // Only its bookings are known by their day (dayOfId).
  const banks = new Set(listSources(db).filter((source) => source.kind === 'raiffeisen').map((source) => source.id));
  const accounts = listAccounts(db).filter((account) => banks.has(account.sourceId));
  const account = accounts.find((item) => item.name === name);
  if (!account) throw new RequestError(404, 'This account doesn\'t exist yet');
  const others = accounts.filter((item) => item !== account);
  const ownAccount = (note: string | null) => {
    const text = (note ?? '').replace(/\s/g, '');
    return others.find((item) => text.includes(item.externalId))?.name ?? null;
  };
  const balance = latestSnapshots(db).find((item) => item.accountId === account.id && item.assetId === CURRENCY);
  const drifts = reconcile(db).some((row) => row.accountId === account.id && row.assetId === CURRENCY && row.status !== 'ok');
  return {
    account: account.name,
    currency: CURRENCY,
    bookings: engineEntries(db)
      .filter((entry) => entry.accountId === account.id && entry.assetId === CURRENCY && entry.externalId !== START_ID && dayOfId(entry.externalId) >= from)
      .map((entry) => ({ id: entry.externalId, day: dayOfId(entry.externalId), amount: entry.amount, ownAccount: ownAccount(entry.note) })),
    balance: balance ? { amount: balance.amount, time: balance.time } : null,
    complete: balance !== undefined && !drifts && !getSyncState(db, account.sourceId)?.lastError,
  };
}

function planFeed(plan: PlanResponse): PlanFeedResponse {
  const { month, savings, settings } = plan;
  const expected = plan.coming.find((item) => item.name === SALARY && item.day === month.until)?.amount ?? month.salary.amount;
  return {
    asOf: plan.asOf,
    salary: { perMonth: expected, last: month.salary.arrived ? { day: month.from, amount: month.salary.amount } : null, next: month.until, thirteenth: settings.thirteenth },
    fixedCosts: plan.costs.map(({ id, name, kind, amount, every, next, from, until }) => ({ id, name, kind, amount, every, next, from, until })),
    taxes: { saved: savings.taxes.saved, thisYear: savings.taxes.thisYear },
    goals: savings.goals.map(({ id, name, target, perMonth, saved, used, main }) => ({ id, name, target, perMonth, saved, used, main })),
    savings: { balance: savings.balance, unassigned: savings.unassigned },
    openQuestions: plan.questions.filter((question) => question.kind === 'taken').map(({ entryId, day, amount }) => ({ entryId, day, amount })),
  };
}

export const feedRoutes: FastifyPluginAsync<ApiDeps> = async (app, { db, config }) => {
  useErrorAnswers(app);
  const check = (request: FastifyRequest, keyFile: string | undefined | null) => {
    if (!keyFile || isForwarded(request)) throw new RequestError(404, 'Not found');
    if (!hasKey(request, keyFile)) throw new RequestError(401, 'Wrong key');
  };
  defineRoute(app, 'accountFeed', async (request, reply) => {
    check(request, config.feed?.keyFile);
    const { from = '0000-01-01' } = request.query;
    if (request.query.from !== undefined && !isDay(from)) throw new RequestError(400, 'from must be a day (YYYY-MM-DD)');
    reply.header('cache-control', 'no-store');
    return accountFeed(db, config.feed!.account, from);
  });
  defineRoute(app, 'planFeed', async (request, reply) => {
    check(request, config.planFeedKeyFile);
    reply.header('cache-control', 'no-store');
    return planFeed(buildPlan(db, config.now()));
  });
};
