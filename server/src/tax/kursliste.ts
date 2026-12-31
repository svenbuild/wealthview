// ESTV Kursliste (docs/TAX-EXPORT.md): the official tax values at 31.12. of cryptocurrencies, the year-end exchange
// rates, and value and income of the funds and shares the app holds, per tax year. Matching the app's assets to it, and its storage.
import type { Asset } from '@wealthview/shared';
import type { Db } from '../db/db';
import { listAssets } from '../db/repo/assets';
import { assetName } from '../prices/names';
import { KurslisteError, KurslisteNotPublished, parseKursliste, xmlFromZip } from './kurslisteFile';

export interface KurslisteCoin {
  symbol: string;
  name: string;
  /** Swiss valor number, if the list gives one. */
  valor: string | null;
  /** Tax value of one unit at 31.12. in CHF. */
  chf: number;
}

export interface KurslisteCurrency {
  /** ISO code, e.g. "EUR". */
  code: string;
  /** CHF per one unit at 31.12. */
  chf: number;
}

/** A fund or share, per unit in CHF. */
export interface KurslisteSecurity {
  /** Tax value at 31.12.; null when the list gives none. */
  chf: number | null;
  /** Taxable income, also what the fund kept: due to who held the unit `before` that day. Null: not published yet. */
  payments: { before: string; chf: number | null }[];
}

export interface KurslisteYear {
  year: number;
  /** Where it came from: the download address, or "upload: <file name>". */
  source: string;
  importedAt: string;
  coins: KurslisteCoin[];
  currencies: KurslisteCurrency[];
  /** By ISIN; null: not in the list. One that is missing was not known to the app when the list was read. */
  securities: Record<string, KurslisteSecurity | null>;
}

/** The year-end rate found for one held asset. */
export interface RateMatch {
  assetId: string;
  symbol: string;
  /** CHF per unit at 31.12.; null without any rate. */
  chf: number | null;
  source: 'kursliste' | 'app' | 'chf' | 'none';
  valor: string | null;
  /** Name in the Kursliste, when matched. */
  kurslisteName: string | null;
  /** Why the Kursliste was not used (shown in the document); null when it was. */
  reason: string | null;
}

/** A Kursliste value further than this from the app's own 31.12. price is taken for another coin with the same symbol. */
export const MAX_PRICE_GAP = 0.25;

const simpleName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Other names providers give a listed coin (Kraken: XBT for Bitcoin, XDG for Dogecoin). */
const NAME_ALIASES: Record<string, string> = { xbt: 'bitcoin', xdg: 'dogecoin' };

/** The app's name of a coin is the Kursliste name: equal (ignoring case and punctuation) or a known alias. */
function sameName(appName: string, coin: KurslisteCoin): boolean {
  const name = simpleName(appName);
  return name === simpleName(coin.name) || NAME_ALIASES[name] === simpleName(coin.name);
}

/**
 * Year-end rate of each held asset. Fiat by its currency code (CHF is 1). A coin by its symbol plus a safety check:
 * several Kursliste coins with the symbol must narrow to one by name; the one left must not be more than MAX_PRICE_GAP
 * away from the app's own price of 31.12., else it is another coin. Without an app price, the names must match too.
 * Everything not matched falls back to the app's price of 31.12. Reasons hold no amounts (the Taxes screen shows them).
 */
export function matchKursliste(held: { asset: Asset; fiat: boolean; appChf: number | null }[], kursliste: KurslisteYear | null): RateMatch[] {
  return held.map(({ asset, fiat, appChf }) => {
    const base = { assetId: asset.id, symbol: asset.symbol, valor: null, kurslisteName: null };
    if (asset.id === 'CHF') return { ...base, chf: 1, source: 'chf', reason: null };
    const fallback = (reason: string): RateMatch => ({ ...base, chf: appChf, source: appChf === null ? 'none' : 'app', reason });
    if (!kursliste) return fallback('Keine Kursliste geladen.');
    if (fiat) {
      const currency = kursliste.currencies.find((item) => item.code === asset.id);
      return currency ? { ...base, chf: currency.chf, source: 'kursliste', reason: null } : fallback('Währung nicht in der Kursliste.');
    }
    const symbol = asset.symbol.toUpperCase();
    let candidates = kursliste.coins.filter((coin) => coin.symbol.toUpperCase() === symbol);
    if (candidates.length > 1) candidates = candidates.filter((coin) => sameName(asset.name, coin));
    const several = 'Mehrere Kryptowährungen mit diesem Kürzel in der Kursliste.';
    if (candidates.length === 0) return fallback(kursliste.coins.some((coin) => coin.symbol.toUpperCase() === symbol) ? several : 'Nicht in der Kursliste.');
    if (candidates.length > 1) return fallback(several);
    const coin = candidates[0]!;
    if (appChf !== null && appChf > 0 && Math.abs(coin.chf / appChf - 1) > MAX_PRICE_GAP) {
      return fallback(`Der Wert von ${coin.symbol} (${coin.name}) in der Kursliste weicht mehr als ${MAX_PRICE_GAP * 100} % vom Marktkurs ab: vermutlich eine andere Kryptowährung.`);
    }
    // Without a market price the value cannot be checked: only a coin with the same name or one an exchange only
    // knows by its symbol (the app then gave it its name), never a token contract (anyone can deploy one with any symbol and name).
    const bareSymbol = simpleName(asset.name) === simpleName(asset.symbol) || asset.name === assetName(asset.id, false);
    if ((appChf === null || appChf <= 0) && (!(sameName(asset.name, coin) || bareSymbol) || asset.id.includes(':'))) {
      return fallback(`${coin.symbol} ist in der Kursliste «${coin.name}»: ohne Marktkurs nicht überprüfbar, daher nicht verwendet.`);
    }
    return { ...base, chf: coin.chf, source: 'kursliste', valor: coin.valor, kurslisteName: coin.name, reason: null };
  });
}

// ---- Storage: the extracted rates of each year, so a document can be made again the same way ----

export function saveKursliste(db: Db, list: KurslisteYear): void {
  db.prepare(`INSERT INTO kursliste (year, source, imported_at, json) VALUES (?, ?, ?, ?)
    ON CONFLICT (year) DO UPDATE SET source = excluded.source, imported_at = excluded.imported_at, json = excluded.json`).run(
    list.year,
    list.source,
    list.importedAt,
    JSON.stringify({ coins: list.coins, currencies: list.currencies, securities: list.securities }),
  );
}

export function readKursliste(db: Db, year: number): KurslisteYear | null {
  const row = db.prepare('SELECT year, source, imported_at AS importedAt, json FROM kursliste WHERE year = ?').get(year) as
    | { year: number; source: string; importedAt: string; json: string }
    | undefined;
  if (!row) return null;
  // A list stored before 1.0.35 has no securities.
  const { coins, currencies, securities = {} } = JSON.parse(row.json) as Pick<KurslisteYear, 'coins' | 'currencies'> & Partial<Pick<KurslisteYear, 'securities'>>;
  return { year: row.year, source: row.source, importedAt: row.importedAt, coins, currencies, securities };
}

const ISIN = 'ISIN:';
/** The ISIN of a fund or share by its asset id; null: none. */
export const isinOfAsset = (assetId: string) => (assetId.startsWith(ISIN) ? assetId.slice(ISIN.length) : null);
/** Every ISIN the app ever held. */
const isinsOf = (db: Db) => listAssets(db).map((asset) => isinOfAsset(asset.id)).filter((isin) => isin !== null);

/**
 * Reads a Kursliste zip and stores its values for `year`. Refuses a list of another year, and a list without
 * year-end values (ESTV fills them in only after the year: such a list is "not published").
 */
export async function importKurslisteZip(db: Db, year: number, zip: Buffer, source: string, now: Date): Promise<KurslisteYear> {
  const parsed = await parseKursliste(await xmlFromZip(zip), isinsOf(db));
  if (parsed.year !== year) throw new KurslisteError(`Das ist die Kursliste ${parsed.year}, nicht ${year}.`);
  if (parsed.coins.length === 0 && parsed.currencies.length === 0) throw new KurslisteNotPublished(year);
  const list: KurslisteYear = { year, source, importedAt: now.toISOString(), coins: parsed.coins, currencies: parsed.currencies, securities: parsed.securities };
  saveKursliste(db, list);
  return list;
}
