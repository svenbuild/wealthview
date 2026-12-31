// Screen id -> page component. Each page is its own piece of script, loaded when its screen is opened first, so a
// screen never pays for the others. Every screen of screens.ts must have a page here (checked by app.test.tsx).
import type { ComponentType } from 'react';
import { part } from './part';

const LOADERS: Record<string, () => Promise<{ default: ComponentType }>> = {
  login: () => import('./pages/login/index'),
  setup: () => import('./pages/setup/index'),
  investments: () => import('./pages/investments/index'),
  money: () => import('./pages/money/index'),
  plan: () => import('./pages/plan/index'),
  overview: () => import('./pages/overview/index'),
  'asset-detail': () => import('./pages/asset-detail/index'),
  account: () => import('./pages/account/index'),
  transactions: () => import('./pages/transactions/index'),
  sources: () => import('./pages/sources/index'),
  reconciliation: () => import('./pages/reconciliation/index'),
  settings: () => import('./pages/settings/index'),
  tax: () => import('./pages/tax/index'),
};

const PARTS = Object.entries(LOADERS).map(([id, script]) => [id, part(script)] as const);

export const PAGES: Record<string, ComponentType> = Object.fromEntries(PARTS.map(([id, { Component }]) => [id, Component]));

/** Loads a page's script before the app asks for it (main.tsx: the page being opened). */
export const LOAD_PAGE: Record<string, () => Promise<unknown>> = Object.fromEntries(PARTS.map(([id, { load }]) => [id, load]));
