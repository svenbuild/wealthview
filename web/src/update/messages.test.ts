import { beforeEach, expect, it, vi } from 'vitest';
import { allowMessages, messagesState, refreshMessages } from './messages';

const plugin = vi.hoisted(() => ({
  available: true,
  state: vi.fn(async () => ({ allowed: false })),
  allow: vi.fn(async () => ({ allowed: true })),
  refresh: vi.fn(async () => {}),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isPluginAvailable: () => plugin.available }, registerPlugin: () => plugin }));

beforeEach(() => {
  vi.clearAllMocks();
  plugin.available = true;
  vi.stubGlobal('androidBridge', {});
});

it('asks the phone', async () => {
  expect(await messagesState()).toEqual({ allowed: false });
  expect(await allowMessages()).toBe(true);
  await refreshMessages();
  expect(plugin.refresh).toHaveBeenCalledTimes(1);
});

it.each([
  ['a browser', () => vi.stubGlobal('androidBridge', undefined)],
  ['an older app', () => void (plugin.available = false)],
])('is left out in %s', async (_where, prepare) => {
  prepare();
  expect(await messagesState()).toBeNull();
  expect(await allowMessages()).toBe(false);
  await refreshMessages();
  for (const method of [plugin.state, plugin.allow, plugin.refresh]) expect(method).not.toHaveBeenCalled();
});
