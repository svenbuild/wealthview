// Pictures the user picks in the app for an asset, an account or a source (0120_picked_logo.sql). They go before every other
// logo. What comes in is read as a picture, whatever its name says, and written anew: nothing of the file itself is kept.
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { LOGO_MAX_BYTES, LOGO_SIZES } from '@wealthview/shared';
import type { Db } from '../db/db';
import { listAccounts } from '../db/repo/accounts';
import { listAssets } from '../db/repo/assets';
import { listSources } from '../db/repo/sources';
import { RequestError } from '../sync/index';

/** A photo of a phone has 12 to 50 million. */
const MAX_PIXELS = 60_000_000;
/** A HEIC takes 25 bytes of memory for each while it is read. Browsers that can read one send a small PNG instead. */
const MAX_HEIC_PIXELS = 13_000_000;
const CANNOT = 'This picture cannot be read. Take a PNG, JPG, WebP or HEIC';
const HEIC = /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/;

/** By the first bytes; null: no picture this app takes (also SVG, which can hold more than a picture). */
function typeOf(data: Buffer): 'plain' | 'heic' | null {
  const start = data.toString('latin1', 0, 12);
  if (start.startsWith('\xff\xd8\xff') || start.startsWith('\x89PNG\r\n\x1a\n') || (start.startsWith('RIFF') && start.endsWith('WEBP'))) return 'plain';
  return start.slice(4, 8) === 'ftyp' && HEIC.test(start.slice(8)) ? 'heic' : null;
}

/** In a thread that ends afterwards: its reader keeps the memory it took, and would hold up every other request. */
const READ_HEIC = `
const { parentPort, workerData } = require('node:worker_threads');
require(workerData.reader).all({ buffer: workerData.data }).then(async ([image]) => {
  if (!image || image.width * image.height > workerData.most) return parentPort.postMessage(null);
  const { width, height, data } = await image.decode();
  parentPort.postMessage({ width, height, data });
});`;
function readHeic(data: Buffer): Promise<{ width: number; height: number; data: Uint8ClampedArray } | null> {
  const worker = new Worker(READ_HEIC, { eval: true, workerData: { data, most: MAX_HEIC_PIXELS, reader: createRequire(import.meta.url).resolve('heic-decode') } });
  return new Promise<Awaited<ReturnType<typeof readHeic>>>((resolve, reject) => worker.once('message', resolve).once('error', reject).once('exit', () => reject(new Error('ended')))).finally(() => void worker.terminate());
}

/** One after the other, so two photos at once do not take twice the memory. */
let last: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const mine = last.then(work, work);
  last = mine.catch(() => {});
  return mine;
};

/** Square: a photo is cut around its middle, a picture with a see-through background keeps all of itself. */
async function squares(data: Buffer): Promise<Buffer[]> {
  // Loaded when a picture is picked, not with the server.
  const { default: sharp } = await import('sharp');
  let picture = sharp(data, { limitInputPixels: MAX_PIXELS, pages: 1 }).rotate();
  if (typeOf(data) === 'heic') {
    const image = await readHeic(data);
    if (!image) throw new RequestError(400, 'This HEIC is too large. Take a JPG of it, or a screenshot');
    picture = sharp(Buffer.from(image.data.buffer), { raw: { width: image.width, height: image.height, channels: 4 } });
  }
  // Small first: the whole of a photo would take 200 MB of memory.
  const { data: raw, info } = await picture.resize(512, 512, { fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const from = () => sharp(raw, { raw: { width: info.width, height: info.height, channels: 4 } });
  const { isOpaque } = await from().stats();
  return Promise.all(LOGO_SIZES.map((size) => from().resize(size, size, { fit: isOpaque ? 'cover' : 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 90, alphaQuality: 100, smartSubsample: true }).toBuffer()));
}

/** Whether there is such an asset, account or source. */
function exists(db: Db, target: string): boolean {
  const [kind, id] = [target.slice(0, target.indexOf(':')), target.slice(target.indexOf(':') + 1)];
  const list = kind === 'asset' ? listAssets(db) : kind === 'account' ? listAccounts(db) : kind === 'source' ? listSources(db) : [];
  return list.some((item) => item.id === id);
}

export async function pickLogo(db: Db, { target, data }: { target?: unknown; data?: unknown }): Promise<void> {
  if (typeof target !== 'string' || !exists(db, target)) throw new RequestError(404, 'There is nothing with this name any more');
  const bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : Buffer.alloc(0);
  if (bytes.length > LOGO_MAX_BYTES) throw new RequestError(400, `The picture is larger than ${LOGO_MAX_BYTES / 1024 / 1024} MB`);
  if (!typeOf(bytes)) throw new RequestError(400, CANNOT);
  const [small, large] = await inTurn(() => squares(bytes)).catch((error: unknown) => {
    throw error instanceof RequestError ? error : new RequestError(400, CANNOT);
  });
  db.prepare('INSERT INTO picked_logo (target, small, large, version) VALUES (?, ?, ?, ?) ON CONFLICT (target) DO UPDATE SET small = excluded.small, large = excluded.large, version = MAX(version + 1, excluded.version)').run(target, small, large, Date.now());
}

export const dropLogo = (db: Db, target: string) => void db.prepare('DELETE FROM picked_logo WHERE target = ?').run(target);

export function pickedLogo(db: Db, target: string, size: number): Buffer | null {
  return (db.prepare(`SELECT ${size > LOGO_SIZES[0] ? 'large' : 'small'} AS picture FROM picked_logo WHERE target = ?`).get(target) as { picture: Buffer } | undefined)?.picture ?? null;
}

/**
 * Where the app looks for them: "PICKED:BTC" for an asset, by its symbol as every icon, "ACCOUNT:<id>" and "SOURCE:<id>". An
 * account without one of its own has the one of its source.
 */
export function pickedLogos(db: Db): [string, string][] {
  const rows = db.prepare('SELECT target, version FROM picked_logo').all() as { target: string; version: number }[];
  if (rows.length === 0) return [];
  const versions = new Map(rows.map((row) => [row.target, row.version]));
  const entry = (key: string, target: string): [string, string][] => (versions.has(target) ? [[key.toUpperCase(), `/api/logos/picked/${encodeURIComponent(target)}?v=${versions.get(target)}`]] : []);
  return [
    ...listAssets(db).flatMap((asset) => entry(`picked:${asset.symbol}`, `asset:${asset.id}`)),
    ...listSources(db).flatMap((source) => entry(`source:${source.id}`, `source:${source.id}`)),
    ...listAccounts(db).flatMap((account) => entry(`account:${account.id}`, versions.has(`account:${account.id}`) ? `account:${account.id}` : `source:${account.sourceId}`)),
  ];
}
