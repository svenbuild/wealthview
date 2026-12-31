// The key for CoinGecko. None is needed: the exchanges price most coins, a key adds the ones they do not list. The file of
// the operator (WV_COINGECKO_KEY_FILE) counts, else the one entered under Settings, which is stored sealed.
import { readFileSync } from 'node:fs';
import type { CoingeckoSettings, RateLimitedHttp } from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { deleteSetting, getSetting, setSetting } from '../db/repo/settings';
import { HttpError } from '../http/index';
import { decryptSecret, encryptSecret, type MasterKey } from '../secrets/index';
import { RequestError } from '../sync/index';
import { COINGECKO_API, coingeckoKeyHeader } from './coingecko';

export interface KeyDeps {
  db: Db;
  config: Pick<Config, 'coingeckoKeyFile' | 'demo'>;
  masterKey: MasterKey | null;
}

const SETTING = 'coingecko_key';
const [OWNER, FIELD] = ['coingecko', 'key'];

/** The key from the file; null when there is none (no file configured, no file, an empty file). Any other read error throws. */
function fileKey(file: string | null): string | null {
  if (!file) return null;
  try {
    return readFileSync(file, 'utf8').trim() || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Throws when the file cannot be read or the stored key not be opened (another master key). */
export function readCoingeckoKey({ db, config, masterKey }: KeyDeps): string | null {
  const own = fileKey(config.coingeckoKeyFile);
  if (own) return own;
  const sealed = getSetting(db, SETTING);
  return sealed && masterKey ? decryptSecret(masterKey, OWNER!, FIELD!, Buffer.from(sealed, 'base64')) : null;
}

/** For display: null also when the key cannot be read. */
export function coingeckoKeyOrNull(deps: KeyDeps): string | null {
  try {
    return readCoingeckoKey(deps);
  } catch {
    return null;
  }
}

export function coingeckoSettings(deps: KeyDeps): CoingeckoSettings {
  let isFile: boolean;
  try {
    isFile = fileKey(deps.config.coingeckoKeyFile) !== null;
  } catch {
    // Not readable for a moment: it is there.
    isFile = true;
  }
  return { state: isFile ? 'server' : coingeckoKeyOrNull(deps) !== null ? 'on' : 'off' };
}

/** Tried once with the price of bitcoin; stored only when CoinGecko takes it. */
export async function setCoingeckoKey(deps: KeyDeps & { http: RateLimitedHttp }, input: unknown): Promise<CoingeckoSettings> {
  const { db, config, masterKey, http } = deps;
  if (config.demo) throw new RequestError(400, 'Not in the demo');
  if (coingeckoSettings(deps).state === 'server') throw new RequestError(400, 'The key is set on this server');
  const key = typeof input === 'string' ? input.trim() : '';
  if (!/^[\w-]{8,100}$/.test(key)) throw new RequestError(400, 'This is no key of CoinGecko');
  if (!masterKey) throw new RequestError(400, 'WV_MASTER_KEY_FILE is not set: keys cannot be stored');
  try {
    await http.json(`${COINGECKO_API}/simple/price?ids=bitcoin&vs_currencies=chf`, { headers: coingeckoKeyHeader(key), maxRetries: 0 });
  } catch (error) {
    const refused = error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 429;
    throw new RequestError(400, refused ? 'CoinGecko does not accept this key. It has to be one of the free Demo plan' : 'CoinGecko does not answer. Try again later');
  }
  setSetting(db, SETTING, encryptSecret(masterKey, OWNER!, FIELD!, key).toString('base64'));
  return coingeckoSettings(deps);
}

export function removeCoingeckoKey(deps: KeyDeps): CoingeckoSettings {
  deleteSetting(deps.db, SETTING);
  return coingeckoSettings(deps);
}
