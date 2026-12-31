// Manual entries: add, edit, delete.
import type { FastifyPluginAsync } from 'fastify';
import { newId } from '@wealthview/shared';
import { checkManualRequest, deleteEmptyManualAccounts, deleteManualLegs, manualOptions, readManualRequest, storeManualEntry } from '../../manual/entries';
import { RequestError } from '../../sync/index';
import { defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';

export const manualRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  useErrorAnswers(app);
  const { db, sync } = deps;
  /** The numbers follow at once; prices of a new coin or an older day follow in the background. */
  const recompute = async (log: { error(data: unknown, message: string): void }) => {
    await sync.recompute().catch((error: unknown) => log.error({ err: error }, 'Recompute failed'));
    void sync.refreshAndRecompute();
  };
  defineRoute(app, 'manualOptions', async () => manualOptions(db));

  defineRoute(app, 'manualEntry', async (request) => {
    const stored = readManualRequest(db, request.params.id);
    if (!stored) throw new RequestError(404, 'Unknown manual entry');
    return { id: request.params.id, request: stored };
  });

  defineRoute(app, 'createManualEntry', async (request) => {
    const checked = checkManualRequest(db, request.body, deps.config.now());
    const id = newId();
    db.transaction(() => storeManualEntry(db, checked, id))();
    await recompute(request.log);
    return { id, request: readManualRequest(db, id)! };
  });

  defineRoute(app, 'updateManualEntry', async (request) => {
    const { id } = request.params;
    if (!readManualRequest(db, id)) throw new RequestError(404, 'Unknown manual entry');
    const checked = checkManualRequest(db, request.body, deps.config.now());
    db.transaction(() => {
      deleteManualLegs(db, id);
      storeManualEntry(db, checked, id);
      deleteEmptyManualAccounts(db);
    })();
    await recompute(request.log);
    return { id, request: readManualRequest(db, id)! };
  });

  defineRoute(app, 'deleteManualEntry', async (request) => {
    const { id } = request.params;
    const deleted = db.transaction(() => {
      const legs = deleteManualLegs(db, id);
      deleteEmptyManualAccounts(db);
      return legs;
    })();
    if (deleted === 0) throw new RequestError(404, 'Unknown manual entry');
    await recompute(request.log);
    return { ok: true as const };
  });
};
