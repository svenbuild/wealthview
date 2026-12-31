// Reconciliation: computed vs reported balance per account and asset (DESIGN.md 2.6).
import type { FastifyPluginAsync } from 'fastify';
import { reconcile } from '../../sync/reconcile';
import { routeAnswers } from '../answerCache';
import { defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';

export const reconciliationRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  useErrorAnswers(app);
  /** Answers kept until the data changes (api/answerCache.ts). */
  const kept = routeAnswers(deps.db, deps.config.now);
  defineRoute(app, 'reconciliation', async (request) => kept('reconciliation', request, () => ({ rows: reconcile(deps.db) })));
};
