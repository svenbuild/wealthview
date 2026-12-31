// Registers a route from the shared route table with typed params, query, body and response.
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from 'fastify';
import {
  API_ROUTES,
  currenciesOf,
  DEFAULT_MODE,
  DISPLAY_CURRENCY_SETTING,
  isDisplayCurrency,
  isDisplayMode,
  type ApiTypes,
  type DisplayCurrency,
  type DisplayMode,
  type RouteName,
} from '@wealthview/shared';
import type { Db } from '../db/db';
import { getSetting } from '../db/repo/settings';

export type ApiRequest<N extends RouteName> = FastifyRequest<{
  Params: ApiTypes[N]['params'];
  /** Query values arrive as strings; numbers (offset, limit) must be parsed by the handler. */
  Querystring: ApiTypes[N]['query'];
  Body: ApiTypes[N]['body'];
}>;

type ApiHandler<N extends RouteName> = (
  request: ApiRequest<N>,
  reply: FastifyReply,
) => Promise<ApiTypes[N]['response']> | ApiTypes[N]['response'];

/** `options`: any Fastify route option except method, url and handler (schema, hooks, config, ...). */
export function defineRoute<N extends RouteName>(
  app: FastifyInstance,
  name: N,
  handler: ApiHandler<N>,
  options: RouteShorthandOptions = {},
): void {
  const spec = API_ROUTES[name];
  app.route({ ...options, method: spec.method, url: spec.path, handler: handler as never });
}

/** The saved display mode, else CHF. */
export function savedMode(db: Db): DisplayMode {
  const saved = getSetting(db, DISPLAY_CURRENCY_SETTING);
  return isDisplayMode(saved) ? saved : DEFAULT_MODE;
}

/** Currency of the user's amounts in a request: query `currency`, else the saved display mode. */
export function currencyOf(query: { currency?: string } | undefined, db: Db): DisplayCurrency {
  if (isDisplayCurrency(query?.currency)) return query.currency;
  return currenciesOf(savedMode(db)).currency;
}

/**
 * Currency of market prices per unit in a request: query `priceCurrency`, else query `currency` (a request that names
 * one currency gets everything in it), else the saved display mode.
 */
export function priceCurrencyOf(query: { currency?: string; priceCurrency?: string } | undefined, db: Db): DisplayCurrency {
  if (isDisplayCurrency(query?.priceCurrency)) return query.priceCurrency;
  if (isDisplayCurrency(query?.currency)) return query.currency;
  return currenciesOf(savedMode(db)).priceCurrency;
}
