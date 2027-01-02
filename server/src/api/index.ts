// API registration. Health lives here; every other route lives in routes/*.ts and auth/.
import type { FastifyInstance } from 'fastify';
import type { Connector, Logger, RateLimitedHttp, SourceKind } from '@wealthview/shared';
import type { Config } from '../config';
import { hasPasskey } from '../db/repo/passkeys';
import type { Db } from '../db/db';
import { setupOpen, type SetupCode } from '../auth/setup';
import type { MasterKey } from '../secrets/index';
import type { SyncService } from '../sync/index';
import type { UpdateCheck } from '../updates/index';
import { defineRoute } from './define';
import { analyticsRoutes } from './routes/analytics';
import { appRoutes } from './routes/app';
import { feedRoutes } from './routes/feed';
import { logosRoutes } from './routes/logos';
import { moneyRoutes } from './routes/money';
import { manualRoutes } from './routes/manual';
import { planRoutes } from './routes/plan';
import { reconciliationRoutes } from './routes/reconciliation';
import { settingsRoutes } from './routes/settings';
import { sourcesRoutes } from './routes/sources';
import { taxRoutes } from './routes/tax';
import { transactionsRoutes } from './routes/transactions';
import { viewsRoutes } from './routes/views';

export interface ApiDeps {
  db: Db;
  config: Config;
  connectors: Record<SourceKind, Connector>;
  sync: SyncService;
  /** Null when there is no master key (tests; a real start always has one, see main.ts). */
  masterKey: MasterKey | null;
  /** Outgoing calls the API makes itself (the ESTV Kursliste). */
  http: RateLimitedHttp;
  /** First-run setup code (fresh instance without a password); default none. */
  setupCode?: SetupCode | null;
  /** For what the operator should know; default none. */
  log?: Logger;
  /** Newer versions of WealthView. */
  updates: UpdateCheck;
}

export async function registerApi(app: FastifyInstance, deps: ApiDeps): Promise<void> {
  defineRoute(app, 'health', async (request) => ({
    version: deps.config.version,
    demo: deps.config.demo,
    setupRequired: setupOpen(deps.db, deps.setupCode ?? null),
    passkeys: hasPasskey(deps.db, request.hostname),
  }));
  await app.register(analyticsRoutes, deps);
  await app.register(transactionsRoutes, deps);
  await app.register(manualRoutes, deps);
  await app.register(moneyRoutes, deps);
  await app.register(planRoutes, deps);
  await app.register(sourcesRoutes, deps);
  await app.register(reconciliationRoutes, deps);
  await app.register(settingsRoutes, deps);
  await app.register(logosRoutes, deps);
  await app.register(appRoutes, deps);
  await app.register(taxRoutes, deps);
  await app.register(viewsRoutes, deps);
  await app.register(feedRoutes, deps);
}
