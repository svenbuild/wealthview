import { lazy, type ComponentType } from 'react';

/**
 * A component whose script is loaded when it is first drawn, or before that with `load`. A script that is there
 * already is drawn at once: React.lazy alone waits for the promise even then, shows the loading state first and, once
 * that was on screen, holds the finished page back for up to 300 ms.
 */
export function part<P>(script: () => Promise<{ default: ComponentType<P> }>) {
  let loaded: { default: ComponentType<P> } | null = null;
  const load = async () => (loaded = await script());
  // React.lazy takes the module from any object with `then`; this one hands it over without waiting.
  const there = { then: (done: (module: typeof loaded) => void) => done(loaded) } as unknown as ReturnType<typeof load>;
  return { load, Component: lazy(() => (loaded ? there : load())) };
}

/** A script that hangs must not hold back the rest of the app (the login after a 401, a required update). */
export const MAX_WAIT_MS = 2000;

/** Resolves once every script has arrived or failed, at the latest after MAX_WAIT_MS. */
export function arrived(scripts: Promise<unknown>[]): Promise<unknown> {
  return Promise.race([Promise.allSettled(scripts), new Promise((done) => setTimeout(done, MAX_WAIT_MS))]);
}
