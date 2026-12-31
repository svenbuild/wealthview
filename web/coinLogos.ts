// The bundled coin logos (assets/coins, served under /coins/) as the app needs to know them: the names of each set,
// so it never asks for a file that is not there, and one version for all of them, so the files can be cached for good
// (the app asks for /coins/...?v=<version>, which changes when any logo does). Given to the app at build time
// (__COIN_LOGOS__ in vite.config.ts and vitest.config.ts) instead of a table with the address of every file.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../assets/coins', import.meta.url));

export interface CoinLogoCatalog {
  /** Names (lower-case symbols, joined by spaces) with a file official/<name>.<size>.webp in every logo size. */
  official: string;
  /** Names with a file cc0/<name>.svg. */
  cc0: string;
  version: string;
}

export function coinLogoCatalog(): CoinLogoCatalog {
  const hash = createHash('sha256');
  const names = (set: string, ending: string) =>
    readdirSync(join(DIR, set))
      .sort()
      .flatMap((file) => {
        hash.update(file).update(readFileSync(join(DIR, set, file)));
        return file.endsWith(ending) ? [file.slice(0, -ending.length)] : [];
      })
      .join(' ');
  const official = names('official', '.128.webp');
  const cc0 = names('cc0', '.svg');
  return { official, cc0, version: hash.digest('hex').slice(0, 8) };
}
