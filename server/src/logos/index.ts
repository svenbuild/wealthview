// Logo cache: the official logo of each held coin that has a CoinGecko id (registry, found automatically or mapped by
// the user), fetched once from CoinGecko (the image the project publishes there), scaled to the sizes icons are shown
// in (LOGO_SIZES) and kept as <data>/logos/<id>.<size>.webp: the original is 250 pixels wide and 10 to 50 KB, far more
// than an icon needs. The app serves the files from its own origin (the CSP allows images from 'self' only). Only
// CoinGecko's own image host is asked, never an address from a user; only PNG, JPEG or WebP up to 256 KB are read.
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COINGECKO_ID, LOGO_SIZES, type Logger, type RateLimitedHttp } from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { listAssets } from '../db/repo/assets';
import { firstEntryDayByAsset } from '../db/repo/entries';
import { resolvePriceRef } from '../prices/assets';
import { COINGECKO_API, coingeckoKeyHeader } from '../prices/coingecko';
import { coingeckoKeyOrNull } from '../prices/key';
import type { MasterKey } from '../secrets/index';
import { errorMessage } from '../errorMessage';
import { readLimited } from '../http/readLimited';

export const LOGO_IMAGE_HOST = 'coin-images.coingecko.com';
const MAX_BYTES = 256 * 1024;
/** A logo that could not be fetched is asked again after a day (the daily refresh runs after every sync). */
const RETRY_MS = 24 * 3_600_000;
/** CoinGecko ids (COINGECKO_ID) are the file names: <id>.<size>.webp. */
const FILE_NAME = new RegExp(`^([a-z0-9]+(?:-[a-z0-9]+)*)\\.(?:${LOGO_SIZES.join('|')})\\.webp$`);
/** An original as it was kept up to 1.0.23: scaled once (refresh), then removed. */
const ORIGINAL_NAME = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.(png|jpg|webp)$/;
/** No logo is larger; a file that claims more is refused before it is decoded. */
const MAX_PIXELS = 2048 * 2048;

/** Image types read, with the first bytes every such file starts with. */
const TYPES: Record<string, (bytes: Buffer) => boolean> = {
  'image/png': (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  'image/webp': (bytes) => bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP',
};

export function logoDir(config: Config): string {
  return join(config.dataDir, 'logos');
}

function filesIn(config: Config): string[] {
  try {
    return readdirSync(logoDir(config));
  } catch {
    return [];
  }
}

/** CoinGecko ids whose logo is cached in every size. */
function cachedIds(config: Config): Set<string> {
  const names = new Set(filesIn(config));
  const ids = [...names].flatMap((name) => FILE_NAME.exec(name)?.[1] ?? []);
  return new Set(ids.filter((id) => LOGO_SIZES.every((size) => names.has(`${id}.${size}.webp`))));
}

/**
 * The logo in every size of LOGO_SIZES, as WebP. Scaled like the browser scaled the original into the icon's square
 * before; never redrawn or recolored. Throws when the bytes are not an image.
 */
export async function scaledLogos(bytes: Buffer): Promise<{ size: number; webp: Buffer }[]> {
  // Loaded when a logo is scaled (once per new coin), not with the server: the image library stays out of its memory.
  const { default: sharp } = await import('sharp');
  return Promise.all(
    LOGO_SIZES.map(async (size) => ({
      size,
      webp: await sharp(bytes, { limitInputPixels: MAX_PIXELS, pages: 1 }).resize(size, size, { fit: 'fill' }).webp({ quality: 90, alphaQuality: 100, smartSubsample: true, effort: 6 }).toBuffer(),
    })),
  );
}

/** Written next to its final name, then renamed: a half-written file is never served. */
async function keepLogo(config: Config, coingeckoId: string, bytes: Buffer): Promise<void> {
  const scaled = await scaledLogos(bytes);
  const dir = logoDir(config);
  mkdirSync(dir, { recursive: true });
  for (const { size, webp } of scaled) {
    const file = join(dir, `${coingeckoId}.${size}.webp`);
    writeFileSync(`${file}.part`, webp);
    renameSync(`${file}.part`, file);
  }
}

/**
 * Coins with an entry: symbol (upper case), asset id, CoinGecko id (undefined: none) and the hidden flag. Hidden coins
 * still show in Transactions, so they count when two coins share a symbol.
 */
function heldCoins(db: Db): { symbol: string; assetId: string; coingeckoId: string | undefined; hidden: boolean }[] {
  const used = firstEntryDayByAsset(db);
  return listAssets(db).flatMap((asset) => {
    if (asset.kind !== 'crypto' || !used.has(asset.id)) return [];
    const id = resolvePriceRef(asset)?.coingeckoId;
    return [{ symbol: asset.symbol.toUpperCase(), assetId: asset.id, coingeckoId: id && COINGECKO_ID.test(id) ? id : undefined, hidden: asset.hidden }];
  });
}

/** Shown (not hidden) held coins that have a CoinGecko id: the ones whose logo is fetched and listed. */
function coinsWithId(db: Db): { symbol: string; coingeckoId: string }[] {
  return heldCoins(db).flatMap(({ symbol, coingeckoId, hidden }) => (coingeckoId && !hidden ? [{ symbol, coingeckoId }] : []));
}

/**
 * The cached logos by symbol (upper case), for `GET /api/logos`: the CoinGecko id, the start of the file names. The
 * app shows icons by symbol: a symbol that two different held coins share gets an empty name, so the app shows a
 * letter circle for both instead of one's logo. The same coin held twice (USDT on an exchange and on a chain, both
 * mapped to tether) keeps its logo.
 */
export function cachedLogos(db: Db, config: Config): Record<string, string> {
  const ids = cachedIds(config);
  const result: Record<string, string> = {};
  for (const symbol of sharedSymbols(db)) result[symbol] = '';
  for (const coin of coinsWithId(db)) {
    if (ids.has(coin.coingeckoId) && !(coin.symbol in result)) result[coin.symbol] = coin.coingeckoId;
  }
  return result;
}

/** Symbols (upper case) of more than one held coin: coins differ by CoinGecko id, without one by asset id. */
function sharedSymbols(db: Db): string[] {
  const coins = new Map<string, Set<string>>();
  for (const coin of heldCoins(db)) coins.set(coin.symbol, (coins.get(coin.symbol) ?? new Set()).add(coin.coingeckoId ?? coin.assetId));
  return [...coins].filter(([, ids]) => ids.size > 1).map(([symbol]) => symbol);
}

/** Path of a cached logo file (WebP); null for any other name or when it is not a regular file. */
export function logoFile(config: Config, name: string): string | null {
  if (!FILE_NAME.test(name)) return null;
  const path = join(logoDir(config), name);
  try {
    return lstatSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

export interface LogoFetcher {
  /** Fetches the missing logos of held coins. Errors are logged, never thrown. */
  refresh(): Promise<void>;
  /**
   * Scales the originals an older version kept, from their files, without asking CoinGecko again. Run at the start of
   * the server, so the logos are there from the first page on. Errors are logged, never thrown.
   */
  scaleOriginals(): Promise<void>;
}

export function createLogoFetcher(deps: { db: Db; http: RateLimitedHttp; config: Config; log: Logger; masterKey?: MasterKey | null }): LogoFetcher {
  const { db, http, config, log } = deps;
  // Without a key CoinGecko allows a few calls per minute: one call every 15 seconds stays well inside.
  http.configure('coingecko-logos', { capacity: 1, refillPerSec: 1 / 15 });
  const failedAt = new Map<string, number>();

  async function fetchLogo(coingeckoId: string): Promise<void> {
    const key = coingeckoKeyOrNull({ db, config, masterKey: deps.masterKey ?? null });
    const query = 'localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false';
    const info = await http.json<{ image?: { large?: unknown } }>(`${COINGECKO_API}/coins/${coingeckoId}?${query}`, {
      bucket: 'coingecko-logos',
      maxRetries: 2,
      headers: key ? coingeckoKeyHeader(key) : {},
    });
    const address = typeof info.image?.large === 'string' ? new URL(info.image.large) : null;
    if (!address || address.protocol !== 'https:' || address.hostname !== LOGO_IMAGE_HOST) throw new Error('no image on CoinGecko\'s image host');
    const response = await http.request(address.toString(), { maxRetries: 2 });
    if (!response.ok) throw new Error(`image answered ${response.status}`);
    const magic = TYPES[response.headers.get('content-type')?.split(';')[0]?.trim() ?? ''];
    if (!magic) {
      await response.body?.cancel();
      throw new Error(`image type ${response.headers.get('content-type')} is not PNG, JPEG or WebP`);
    }
    const bytes = await readLimited(response, MAX_BYTES);
    if (!magic(bytes)) throw new Error('image content does not match its type');
    await keepLogo(config, coingeckoId, bytes);
  }

  return {
    async scaleOriginals() {
      if (config.demo) return;
      const cached = cachedIds(config);
      for (const name of filesIn(config)) {
        const id = ORIGINAL_NAME.exec(name)?.[1];
        if (!id) continue;
        const file = join(logoDir(config), name);
        try {
          if (!cached.has(id)) await keepLogo(config, id, readFileSync(file));
          // Only once its scaled files are there: an original that could not be scaled or written stays.
          rmSync(file, { force: true });
        } catch (error) {
          // refresh() fetches it again, like a logo never cached; the original goes at the next start.
          log.warn('Logo not scaled', { coingeckoId: id, error: errorMessage(error) });
        }
      }
    },
    async refresh() {
      if (config.demo) return;
      const cached = cachedIds(config);
      const now = config.now().getTime();
      const missing = [...new Set(coinsWithId(db).map((coin) => coin.coingeckoId))].filter(
        (id) => !cached.has(id) && now - (failedAt.get(id) ?? -Infinity) >= RETRY_MS,
      );
      for (const id of missing) {
        try {
          await fetchLogo(id);
          failedAt.delete(id);
          log.info('Logo cached', { coingeckoId: id });
        } catch (error) {
          failedAt.set(id, now);
          log.warn('Logo not cached', { coingeckoId: id, error: errorMessage(error) });
        }
      }
    },
  };
}
