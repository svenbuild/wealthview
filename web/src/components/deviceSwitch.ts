// A choice for the whole app, kept per device (localStorage): privacy mode, the log scale of the charts, the order of
// the overview's list. Every component that reads it through use() re-renders when it changes.
import { useSyncExternalStore } from 'react';

interface DeviceChoice<T> {
  get(): T;
  set(value: T): void;
  use(): T;
}

/** One of `options`, the first one until another is picked. */
export function deviceChoice<T extends string>(storageKey: string, options: readonly T[]): DeviceChoice<T> {
  let picked = options[0]!;
  try {
    const stored = globalThis.localStorage?.getItem(storageKey);
    picked = options.find((option) => option === stored) ?? picked;
  } catch {
    // Private window or blocked storage: the first option.
  }
  const listeners = new Set<() => void>();
  const get = () => picked;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    get,
    set(value) {
      if (value === picked) return;
      picked = value;
      try {
        globalThis.localStorage?.setItem(storageKey, value);
      } catch {
        // Private window or blocked storage: the choice still works until the page is closed.
      }
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(subscribe, get, get),
  };
}

/** A yes/no choice, off until it is turned on. */
export function deviceSwitch(storageKey: string): DeviceChoice<boolean> {
  const choice = deviceChoice(storageKey, ['0', '1']);
  return { get: () => choice.get() === '1', set: (on) => choice.set(on ? '1' : '0'), use: () => choice.use() === '1' };
}
