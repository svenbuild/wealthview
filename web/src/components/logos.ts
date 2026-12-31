// Coin logos the server keeps for held coins, shared by every icon: the list comes with the app's start answer
// (api/boot.tsx) and is asked again (GET /api/logos) on page changes, at most every few minutes.
import { useSyncExternalStore } from 'react';
import { LOGO_SIZES } from '@wealthview/shared';
import { apiRequest } from '../api/client';

let serverLogos: Record<string, string> = {};
let loadedAt = -Infinity;
/** The server fetches a new coin's logo in the background after a sync: the list is asked again at most this often. */
const RELOAD_MS = 5 * 60_000;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Symbol (upper case) to the address of the server's logo file. Empty until loaded, and when the call fails. */
export function useServerLogos(): Record<string, string> {
  return useSyncExternalStore(subscribe, () => serverLogos);
}

/** What the server says about the logo of a symbol now (colors outside of a component). */
export const serverLogoOf = (symbol: string): string | undefined => serverLogos[symbol.toUpperCase()];

/** Address of a picture the user picked, in the size an icon of `size` pixels needs here. */
export const pickedLogoUrl = (address: string | undefined, size: number): string | undefined => address && `${address}&size=${LOGO_SIZES.find((edge) => edge >= size * window.devicePixelRatio) ?? LOGO_SIZES.at(-1)}`;

/** The list of the app's start answer. */
export function setServerLogos(logos: Record<string, string>, now = Date.now()): void {
  serverLogos = logos;
  loadedAt = now;
  for (const listener of listeners) listener();
}

/**
 * Loads the list, unless it was loaded within the last minutes (the app calls this on every page change). A failure
 * leaves it as it was (the icons fall back to the bundled logos).
 */
export async function loadServerLogos(now = Date.now()): Promise<void> {
  if (now - loadedAt < RELOAD_MS) return;
  loadedAt = now;
  try {
    setServerLogos((await apiRequest('logos')).logos, now);
  } catch {
    // Not worth a message: every icon still has a fallback. Asked again on the next page change.
    loadedAt = -Infinity;
  }
}
