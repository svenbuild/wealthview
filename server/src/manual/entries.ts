// Manual entries (DESIGN.md 2.2): entries the user adds by hand, stored like any connector entry, so the engine,
// reconciliation, analytics, the CSV and the tax report treat them alike. One manual entry is one group
// "manual:<id>" of one or more legs with external ids "manual:<id>:<leg>"; the request is kept in raw_json, so it
// can be edited (its legs are replaced) and deleted. New accounts belong to the built-in source "Manual".
import Big from 'big.js';
import {
  FIAT_CURRENCIES,
  MANUAL_ENTRY_PREFIX,
  MANUAL_KINDS,
  MANUAL_SOURCE_ID,
  newId,
  swissToUtc,
  TRANSIT_ACCOUNT_ID,
  type Account,
  type EntryKind,
  type ManualAccountRef,
  type ManualAssetRef,
  type ManualEntryRequest,
  type ManualOptionsResponse,
  accountName,
} from '@wealthview/shared';
import type { Db } from '../db/db';
import { listAccounts, listDuplicates, setBackfillComplete, upsertAccount } from '../db/repo/accounts';
import { getAsset, insertMissingAssets, listAssets } from '../db/repo/assets';
import { setTransferLink } from '../db/repo/entries';
import { listSources } from '../db/repo/sources';
import { KNOWN_COINS } from '../prices/assets';
import { assetName } from '../prices/names';
import { RequestError } from '../sync/index';

const MAX_NOTE = 500;
const MAX_NAME = 60;
const MAX_CHF = 1e15;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Accounts a manual entry can be booked on: every account but transit and repeated ones. */
function bookable(db: Db): Account[] {
  const duplicates = listDuplicates(db);
  return listAccounts(db).filter((account) => account.id !== TRANSIT_ACCOUNT_ID && !duplicates.has(account.id));
}

export function manualOptions(db: Db): ManualOptionsResponse {
  const names = new Map(listSources(db, true).map((source) => [source.id, source.name]));
  const accounts = bookable(db)
    .map((account) => ({ id: account.id, name: accountName(account), sourceName: names.get(account.sourceId) ?? account.sourceId, manual: account.sourceId === MANUAL_SOURCE_ID }))
    .sort((a, b) => Number(b.manual) - Number(a.manual) || a.sourceName.localeCompare(b.sourceName) || a.name.localeCompare(b.name));
  const assets = listAssets(db)
    .filter((asset) => !asset.hidden || asset.id === 'CHF')
    .map((asset) => ({ id: asset.id, symbol: asset.symbol, name: asset.name }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
  return { accounts, assets };
}

/** A checked request: the account and asset references as given, times and amounts parsed. */
interface CheckedRequest {
  request: ManualEntryRequest;
  time: string;
  quantity: Big;
}

function checkAccountRef(value: unknown, field: string, db: Db): ManualAccountRef {
  if (!isObject(value)) throw new RequestError(400, `${field}: pick an account or name a new one`);
  if (typeof value.id === 'string') {
    if (!bookable(db).some((account) => account.id === value.id)) throw new RequestError(400, `${field}: unknown account`);
    return { id: value.id };
  }
  if (typeof value.newName === 'string') {
    const name = value.newName.trim();
    if (name === '' || name.length > MAX_NAME || [...name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new RequestError(400, `${field}: a name of 1 to ${MAX_NAME} characters`);
    return { newName: name };
  }
  throw new RequestError(400, `${field}: pick an account or name a new one`);
}

function checkAssetRef(value: unknown, db: Db): ManualAssetRef {
  if (!isObject(value)) throw new RequestError(400, 'asset: pick an asset or enter a coin symbol');
  if (typeof value.id === 'string') {
    if (!getAsset(db, value.id)) throw new RequestError(400, 'asset: unknown asset');
    return { id: value.id };
  }
  if (typeof value.newSymbol === 'string') {
    const symbol = value.newSymbol.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,12}$/.test(symbol)) throw new RequestError(400, 'asset: a coin symbol of 2 to 12 letters or digits, e.g. DOT');
    return { newSymbol: symbol };
  }
  throw new RequestError(400, 'asset: pick an asset or enter a coin symbol');
}

/** Validates a request (400 with a plain message). `now` limits the time: nothing in the future. */
export function checkManualRequest(db: Db, body: unknown, now: Date): CheckedRequest {
  if (!isObject(body)) throw new RequestError(400, 'Body must be an object');
  const kind = body.kind;
  if (!(MANUAL_KINDS as readonly unknown[]).includes(kind)) throw new RequestError(400, `kind must be one of ${MANUAL_KINDS.join(', ')}`);
  const localTime = typeof body.localTime === 'string' ? body.localTime : '';
  const time = swissToUtc(localTime);
  if (!time) throw new RequestError(400, 'localTime: a date and time like 2025-03-01T14:30 (Swiss time)');
  if (Date.parse(time) > now.getTime()) throw new RequestError(400, 'The time is in the future');
  if (Date.parse(time) < Date.parse('2009-01-01T00:00:00Z')) throw new RequestError(400, 'The time is before 2009');
  const account = checkAccountRef(body.account, 'account', db);
  const toAccount = kind === 'transfer' ? checkAccountRef(body.toAccount, 'toAccount', db) : null;
  if (toAccount && JSON.stringify(toAccount).toLowerCase() === JSON.stringify(account).toLowerCase()) {
    throw new RequestError(400, 'A transfer moves between two different accounts');
  }
  const asset = checkAssetRef(body.asset, db);
  const assetId = 'id' in asset ? asset.id : asset.newSymbol;
  if ((kind === 'buy' || kind === 'sell') && assetId === 'CHF') throw new RequestError(400, 'You can only buy or sell a coin for CHF. Pick another asset');
  const text = typeof body.quantity === 'string' ? body.quantity.trim().replace(/'/g, '') : '';
  if (!/^\d+(\.\d+)?$/.test(text) || text.length > 40) throw new RequestError(400, 'quantity: a positive number like 12.5');
  const quantity = new Big(text);
  if (quantity.lte(0)) throw new RequestError(400, 'quantity must be more than 0');
  const chfValue = body.chfValue ?? null;
  if (chfValue !== null && (typeof chfValue !== 'number' || !Number.isFinite(chfValue) || chfValue < 0 || chfValue >= MAX_CHF)) {
    throw new RequestError(400, 'chfValue: a CHF amount of 0 or more, or empty');
  }
  if ((kind === 'buy' || kind === 'sell') && (chfValue === null || chfValue <= 0)) throw new RequestError(400, `A ${kind} needs the CHF amount ${kind === 'buy' ? 'paid' : 'received'}`);
  const note = body.note ?? null;
  if (note !== null && (typeof note !== 'string' || note.length > MAX_NOTE)) throw new RequestError(400, `note: text of at most ${MAX_NOTE} characters`);
  const request: ManualEntryRequest = {
    localTime,
    kind: kind as ManualEntryRequest['kind'],
    account,
    ...(toAccount ? { toAccount } : {}),
    asset,
    quantity: quantity.toFixed(),
    chfValue: kind === 'transfer' ? null : (chfValue as number | null),
    note: typeof note === 'string' && note.trim() !== '' ? note.trim() : null,
  };
  return { request, time, quantity };
}

/** The account of a reference: an existing one, an existing manual account of that name, or a new manual account. */
function resolveAccount(db: Db, ref: ManualAccountRef): string {
  if ('id' in ref) return ref.id;
  const existing = listAccounts(db, MANUAL_SOURCE_ID).find((account) => account.name.toLowerCase() === ref.newName.toLowerCase());
  if (existing) return existing.id;
  const account = upsertAccount(db, MANUAL_SOURCE_ID, { externalId: `manual:${newId()}`, name: ref.newName, type: 'wallet', chain: null, historyComplete: true });
  setBackfillComplete(db, account.id, true);
  return account.id;
}

/** The asset id of a reference; a new coin is stored (name and decimals of a known coin), the price resolver then finds its price. */
function resolveAsset(db: Db, ref: ManualAssetRef): string {
  if ('id' in ref) return ref.id;
  const id = ref.newSymbol;
  if (!getAsset(db, id)) {
    const fiat = FIAT_CURRENCIES.has(id);
    insertMissingAssets(db, [{ id, symbol: id, name: assetName(id, fiat), kind: fiat ? 'fiat' : 'crypto', decimals: KNOWN_COINS[id]?.decimals ?? (fiat ? 2 : 18) }]);
  }
  return id;
}

interface Leg {
  key: string;
  accountId: string;
  kind: EntryKind;
  assetId: string;
  amount: Big;
  quoteChf: number | null;
}

/** The legs of a manual entry (buy: CHF paid in from outside, then traded; sell: traded, then the CHF paid out). */
function legsOf(request: ManualEntryRequest, accountId: string, toAccountId: string | null, assetId: string, quantity: Big): Leg[] {
  const value = request.chfValue;
  const one = (kind: EntryKind, amount: Big): Leg[] => [{ key: 'asset', accountId, kind, assetId, amount, quoteChf: value }];
  switch (request.kind) {
    case 'income':
      return one('income', quantity);
    case 'deposit':
      return one('deposit', quantity);
    case 'withdrawal':
      return one('withdrawal', quantity.neg());
    case 'fee':
      return one('fee', quantity.neg());
    case 'buy': {
      const chf = new Big(value!).round(2);
      return [
        { key: 'cash', accountId, kind: 'deposit', assetId: 'CHF', amount: chf, quoteChf: null },
        { key: 'chf', accountId, kind: 'trade', assetId: 'CHF', amount: chf.neg(), quoteChf: value },
        { key: 'asset', accountId, kind: 'trade', assetId, amount: quantity, quoteChf: value },
      ];
    }
    case 'sell': {
      const chf = new Big(value!).round(2);
      return [
        { key: 'asset', accountId, kind: 'trade', assetId, amount: quantity.neg(), quoteChf: value },
        { key: 'chf', accountId, kind: 'trade', assetId: 'CHF', amount: chf, quoteChf: value },
        { key: 'cash', accountId, kind: 'withdrawal', assetId: 'CHF', amount: chf.neg(), quoteChf: null },
      ];
    }
    case 'transfer':
      return [
        { key: 'from', accountId, kind: 'withdrawal', assetId, amount: quantity.neg(), quoteChf: null },
        { key: 'to', accountId: toAccountId!, kind: 'deposit', assetId, amount: quantity, quoteChf: null },
      ];
  }
}

const manualGroup = (id: string) => `${MANUAL_ENTRY_PREFIX}${id}`;

/**
 * Stores a manual entry (inside a transaction): its accounts and a new asset if needed, its legs, and for a transfer
 * the confirmed pair. `id` keeps the id of an edited entry.
 */
export function storeManualEntry(db: Db, checked: CheckedRequest, id: string): void {
  const { request, time, quantity } = checked;
  const accountId = resolveAccount(db, request.account);
  const toAccountId = request.toAccount ? resolveAccount(db, request.toAccount) : null;
  if (toAccountId === accountId) throw new RequestError(400, 'A transfer moves between two different accounts');
  const assetId = resolveAsset(db, request.asset);
  const insert = db.prepare(`INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount, tx_hash, quote_chf, note, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`);
  const ids = new Map<string, string>();
  // Stored with the accounts and the asset as ids, so an edit shows what it is booked on now.
  const stored: ManualEntryRequest = { ...request, account: { id: accountId }, ...(toAccountId ? { toAccount: { id: toAccountId } } : {}), asset: { id: assetId } };
  const raw = JSON.stringify({ manual: stored });
  for (const leg of legsOf(request, accountId, toAccountId, assetId, quantity)) {
    const entryId = newId(Date.parse(time));
    ids.set(leg.key, entryId);
    insert.run(entryId, leg.accountId, `${manualGroup(id)}:${leg.key}`, time, manualGroup(id), leg.kind, leg.assetId, leg.amount.toFixed(), leg.quoteChf, request.note, raw);
  }
  if (request.kind === 'transfer') setTransferLink(db, { outEntryId: ids.get('from')!, inEntryId: ids.get('to')!, state: 'confirmed' });
}

/** Deletes the legs of a manual entry (overrides and links go with them). */
export function deleteManualLegs(db: Db, id: string): number {
  return db.prepare('DELETE FROM entry WHERE group_id = ?').run(manualGroup(id)).changes;
}

/** Deletes the manual accounts without entries (after a manual entry was deleted or moved). */
export function deleteEmptyManualAccounts(db: Db): void {
  db.prepare('DELETE FROM account WHERE source_id = ? AND NOT EXISTS (SELECT 1 FROM entry WHERE entry.account_id = account.id)').run(MANUAL_SOURCE_ID);
}

/** The stored request of a manual entry, or null when it does not exist. */
export function readManualRequest(db: Db, id: string): ManualEntryRequest | null {
  const row = db.prepare('SELECT raw_json AS raw FROM entry WHERE group_id = ? LIMIT 1').get(manualGroup(id)) as { raw: string | null } | undefined;
  return row?.raw ? ((JSON.parse(row.raw) as { manual?: ManualEntryRequest }).manual ?? null) : null;
}
