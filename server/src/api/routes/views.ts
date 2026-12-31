// Views (shared/src/views.ts): the filter of a request, and the views the user saved.
import type { FastifyPluginAsync } from 'fastify';
import { MAX_SAVED_VIEWS, MAX_VIEW_NAME, newId, sameView, VIEW_GROUPS, viewQuery, type SavedView, type ViewFilter, type ViewItem, type ViewQuery, type ViewsResponse } from '@wealthview/shared';
import type { Db } from '../../db/db';
import { getSetting, setSetting } from '../../db/repo/settings';
import { RequestError } from '../../sync/index';
import { usedViewGroups, viewPriceSources } from '../../sync/recompute';
import { defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';

const SAVED_VIEWS_SETTING = 'views';
const MAX_ITEMS = 200;

/** A checked filter; null when it leaves nothing out ("All"). */
function filterOf(group: unknown, without: unknown): ViewFilter | null {
  if (group !== null && !(VIEW_GROUPS as readonly unknown[]).includes(group)) throw new RequestError(400, 'Unknown view');
  const isItem = (item: unknown): item is ViewItem => typeof item === 'string' && ((/^(asset|source|account):./.test(item) || /^cash:[^:]+:./.test(item)) || VIEW_GROUPS.some((name) => item === `group:${name}`));
  if (!Array.isArray(without) || without.length > MAX_ITEMS || !without.every(isItem)) throw new RequestError(400, 'without must list assets, sources, accounts and groups');
  const view = { group: group as ViewFilter['group'], without };
  return Object.keys(viewQuery(view)).length > 0 ? view : null;
}

/** The view of a request; null: all. */
export function viewOf(query: ViewQuery | undefined): ViewFilter | null {
  const { group, without } = query ?? {};
  if (!group && !without) return null;
  let list: unknown;
  try {
    list = without ? JSON.parse(without) : [];
  } catch {
    list = null;
  }
  return filterOf(group || null, list);
}

const savedViews = (db: Db) => JSON.parse(getSetting(db, SAVED_VIEWS_SETTING) ?? '[]') as SavedView[];

export const viewsAnswer = (db: Db): ViewsResponse => ({ groups: usedViewGroups(db), priceSources: viewPriceSources(db), saved: savedViews(db) });

export const viewsRoutes: FastifyPluginAsync<ApiDeps> = async (app, { db }) => {
  useErrorAnswers(app);
  const store = (views: SavedView[]) => {
    setSetting(db, SAVED_VIEWS_SETTING, JSON.stringify(views));
    return viewsAnswer(db);
  };
  /** A name no other view has. */
  const nameOf = (value: unknown, others: SavedView[]) => {
    const name = typeof value === 'string' ? value.trim() : '';
    if (name === '' || name.length > MAX_VIEW_NAME) throw new RequestError(400, `A view needs a name of at most ${MAX_VIEW_NAME} characters`);
    if (['all', 'invest', ...VIEW_GROUPS, ...others.map((view) => view.name.toLowerCase())].includes(name.toLowerCase())) throw new RequestError(400, 'There is a view with this name already');
    return name;
  };
  const known = (id: string) => {
    const views = savedViews(db);
    if (!views.some((view) => view.id === id)) throw new RequestError(404, 'Unknown view');
    return views;
  };

  defineRoute(app, 'views', async () => viewsAnswer(db));
  defineRoute(app, 'saveView', async (request) => {
    const views = savedViews(db);
    if (views.length >= MAX_SAVED_VIEWS) throw new RequestError(400, `There are ${MAX_SAVED_VIEWS} views already. Delete one first.`);
    const { name, group, without } = request.body ?? {};
    const filter = filterOf(group ?? null, without);
    if (!filter) throw new RequestError(400, 'This view shows everything');
    const same = views.find((view) => sameView(view, filter));
    if (same) throw new RequestError(400, `This view is saved already as ${same.name}`);
    return store([...views, { id: newId(), name: nameOf(name, views), ...filter }]);
  });
  defineRoute(app, 'renameView', async (request) => {
    const { viewId } = request.params;
    const views = known(viewId);
    const name = nameOf(request.body?.name, views.filter((view) => view.id !== viewId));
    return store(views.map((view) => (view.id === viewId ? { ...view, name } : view)));
  });
  defineRoute(app, 'deleteView', async (request) => store(known(request.params.viewId).filter((view) => view.id !== request.params.viewId)));
};
