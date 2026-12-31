// Logos the operator puts into <data>/logos/own: they go before the ones the app brings. The name of a file says what it is
// for: a kind of source ("kraken.svg"), or a word in the name of a fund or share ("ubs.webp" for every fund with UBS in its name).
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config';
import { logoDir } from './index';

const TYPES: Record<string, string> = { svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png' };
const FILE = /^([a-z0-9][a-z0-9 &-]{0,59})\.(svg|webp|png)$/;
const MAX_BYTES = 256 * 1024;

export interface OwnLogo {
  /** Lower case, without the ending. */
  name: string;
  file: string;
  /** Changes with the file. */
  version: number;
}

const ownDir = (config: Config) => join(logoDir(config), 'own');

export function ownLogos(config: Config): OwnLogo[] {
  let files: string[];
  try {
    files = readdirSync(ownDir(config));
  } catch {
    return [];
  }
  return files.sort().flatMap((file) => {
    const name = FILE.exec(file)?.[1];
    if (!name) return [];
    const stat = statSync(join(ownDir(config), file), { throwIfNoEntry: false });
    return stat?.isFile() && stat.size <= MAX_BYTES ? [{ name, file, version: Math.round(stat.mtimeMs) }] : [];
  });
}

/** Path and type of one of them; null for any other name. */
export function ownLogoFile(config: Config, file: string): { path: string; type: string } | null {
  const own = ownLogos(config).find((item) => item.file === file);
  return own ? { path: join(ownDir(config), own.file), type: TYPES[own.file.split('.').at(-1)!]! } : null;
}
