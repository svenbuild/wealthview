// Repo for `asset`.
import type { Asset, AssetKind, AutoPrice, PriceRef, RawAsset } from '@wealthview/shared';
import type { Db } from '../db';

interface AssetRecord {
  id: string;
  symbol: string;
  name: string;
  kind: string;
  decimals: number;
  price_ref_json: string | null;
  auto_price_json: string | null;
  hidden: number;
}

function toAsset(row: AssetRecord): Asset {
  return {
    id: row.id,
    symbol: row.symbol,
    name: row.name,
    kind: row.kind as AssetKind,
    decimals: row.decimals,
    priceRef: row.price_ref_json === null ? null : (JSON.parse(row.price_ref_json) as PriceRef),
    autoPrice: row.auto_price_json === null ? null : (JSON.parse(row.auto_price_json) as AutoPrice),
    hidden: row.hidden === 1,
  };
}

export function listAssets(db: Db): Asset[] {
  return (db.prepare('SELECT * FROM asset ORDER BY id').all() as AssetRecord[]).map(toAsset);
}

export function getAsset(db: Db, id: string): Asset | null {
  const row = db.prepare('SELECT * FROM asset WHERE id = ?').get(id) as AssetRecord | undefined;
  return row ? toAsset(row) : null;
}

/** Inserts unknown assets; never overwrites an existing row (user mappings and hidden flags stay). */
export function insertMissingAssets(db: Db, assets: RawAsset[]): number {
  const statement = db.prepare(`INSERT INTO asset (id, symbol, name, kind, decimals, price_ref_json, hidden)
    VALUES (?, ?, ?, ?, ?, NULL, ?) ON CONFLICT (id) DO NOTHING`);
  const rename = db.prepare('UPDATE asset SET name = ? WHERE id = ? AND name <> ?');
  let inserted = 0;
  for (const asset of assets) {
    if (asset.changes) rename.run(asset.name, asset.id, asset.name);
    inserted += statement.run(asset.id, asset.symbol, asset.name, asset.kind, asset.decimals, asset.hidden ? 1 : 0).changes;
  }
  return inserted;
}

/** User settings from the Settings screen. */
export function setAssetSettings(db: Db, id: string, settings: { priceRef?: PriceRef | null; hidden?: boolean }): void {
  if (settings.priceRef !== undefined) {
    db.prepare('UPDATE asset SET price_ref_json = ? WHERE id = ?').run(settings.priceRef === null ? null : JSON.stringify(settings.priceRef), id);
  }
  if (settings.hidden !== undefined) db.prepare('UPDATE asset SET hidden = ? WHERE id = ?').run(settings.hidden ? 1 : 0, id);
}

/** The price source the price service resolved by itself (never touched by Settings). */
export function setAutoPrice(db: Db, id: string, autoPrice: AutoPrice): void {
  db.prepare('UPDATE asset SET auto_price_json = ? WHERE id = ?').run(JSON.stringify(autoPrice), id);
}
