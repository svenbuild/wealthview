// The demo somebody looks at (WV_DEMO=1, and "Look at the demo first"): the story of the tests (seed.ts) and beside its
// coins a whole household (household.ts), read by the real connectors from files as the bank, Revolut and the broker give
// them. Then what a user adds by hand: categories, the plan, goals, notes and papers for the taxes. Everything is in order
// here: no source fails, every balance is right.
import type { Connector, RateLimitedHttp, SourceKind } from '@wealthview/shared';
import { newId } from '@wealthview/shared';
import { DEMO_NOW } from '../config';
import { connectors } from '../connectors/index';
import { createFakeConnector } from '../connectors/fake/index';
import { listAccounts } from '../db/repo/accounts';
import { insertMissingAssets } from '../db/repo/assets';
import { setPartyCategory } from '../db/repo/categories';
import { allEntries, setTransferLink } from '../db/repo/entries';
import { setNote } from '../db/repo/notes';
import { addCost, addTaxes, saveGoal } from '../db/repo/plan';
import { upsertDailyPrices, upsertLatestPrices } from '../db/repo/prices';
import { insertSnapshots } from '../db/repo/snapshots';
import { insertSource, saveSyncState, updateSource } from '../db/repo/sources';
import type { Db } from '../db/db';
import { saveSettings, startPots } from '../plan/plan';
import { priceOn, type DayPrice } from '../prices/yahoo';
import { sealSecrets, type MasterKey } from '../secrets/index';
import { sourceContext, storeImport } from '../sync/runner';
import { addDocument } from '../tax/documents';
import { saveKursliste } from '../tax/kursliste';
import { saveTaxPerson } from '../tax/person';
import { BANK_ACCOUNTS, bankFiles, BONUS, DIVIDEND, ETFS, EUR_IN_CHF, FUND_PRICES, FUND_START, IBANS, INCOME_FUND, PAYDAY, positionsFile, revolutFile } from './household';
import { PAPERS } from './papers';
import { mulberry32 } from './random';
import { DAYS, DEMO_UNPRICED_ASSET, demoAccountId, demoKursliste, demoSourceData, demoSources, demoTransfers, round } from './story';

type BankKind = 'raiffeisen' | 'revolut' | 'finanzeninvest';
const CREATED = '2023-11-21T09:00:00.000Z';
const SYNCED = '2026-11-21T05:45:00.000Z';

let random = mulberry32(0);
/** The same ids at every start: a bookmark of a visitor stays right. */
const idAt = (time: string) => newId(Date.parse(time), () => Uint8Array.from({ length: 10 }, () => Math.floor(random() * 256)));

const BANKS: { kind: BankKind; name: string; syncIntervalMin: number; config: Record<string, unknown>; files: () => Buffer[] }[] = [
  { kind: 'raiffeisen', name: 'Raiffeisen', syncIntervalMin: 15, config: { accounts: BANK_ACCOUNTS, funds: [{ iban: IBANS.funds, ...FUND_START }] }, files: bankFiles },
  { kind: 'revolut', name: 'Revolut', syncIntervalMin: 480, config: {}, files: () => [revolutFile()] },
  { kind: 'finanzeninvest', name: 'Finanzen Invest', syncIntervalMin: 120, config: {}, files: () => [positionsFile()] },
];

// ---- Prices of the funds, as Yahoo Finance answers (prices/yahoo.ts) ----

const quoted = new Map<string, { currency: string; prices: DayPrice[] }>([...ETFS.map((etf) => [etf.symbol, { currency: 'EUR', prices: FUND_PRICES.get(etf.isin)! }] as const), ['EURCHF=X', { currency: 'CHF', prices: EUR_IN_CHF }]]);

const madeUpPrices: RateLimitedHttp = {
  configure() {},
  request: () => Promise.reject(new Error('The demo makes no network calls')),
  json: async <T>(address: string) => {
    const url = new URL(address);
    const etf = ETFS.find((item) => item.isin === url.searchParams.get('q'));
    if (etf) return { quotes: [{ symbol: etf.symbol, longname: etf.name }] } as T;
    const { currency, prices } = quoted.get(decodeURIComponent(url.pathname.split('/').at(-1)!))!;
    return { chart: { result: [{ meta: { currency, exchangeTimezoneName: 'UTC' }, timestamp: prices.map(({ day }) => Date.parse(day) / 1000), indicators: { quote: [{ close: prices.map(({ price }) => price) }] } }] } } as T;
  },
};

function storePrices(db: Db): void {
  const inFrancs = [INCOME_FUND, ...ETFS].map(({ isin }) => ({
    assetId: `ISIN:${isin}`,
    prices: FUND_PRICES.get(isin)!.map(({ day, price }) => ({ day, chf: isin === INCOME_FUND.isin ? price : round(price * priceOn(EUR_IN_CHF, day)!, 4) })),
  }));
  // The token without a price in the story has one here.
  inFrancs.push({ assetId: DEMO_UNPRICED_ASSET, prices: DAYS.filter((day) => day >= '2026-03-01').map((day) => ({ day, chf: 0.12 })) });
  upsertDailyPrices(db, inFrancs.flatMap(({ assetId, prices }) => prices.map((price) => ({ assetId, ...price, provider: 'demo' }))));
  upsertLatestPrices(db, inFrancs.map(({ assetId, prices }) => ({ assetId, chf: prices.at(-1)!.chf, time: DEMO_NOW, provider: 'demo' })));
}

// ---- The banks ----

async function readBanks(db: Db, masterKey: MasterKey): Promise<void> {
  const context = { db, config: { esploraUrl: null, bankMailDir: null, allowPrivateServers: false, now: () => new Date(DEMO_NOW) } as unknown as Parameters<typeof sourceContext>[0]['config'], connectors, http: madeUpPrices, masterKey };
  for (const { kind, name, syncIntervalMin, config, files } of BANKS) {
    const id = idAt(CREATED);
    insertSource(db, { id, kind, name, config, secretEnc: null, enabled: true, syncIntervalMin, createdAt: CREATED });
    let source = { config };
    for (const data of files()) {
      const accountIds = new Map(listAccounts(db, id).map((account) => [account.externalId, account.id]));
      const result = await connectors[kind].importFile!(sourceContext(context, source, {}, new AbortController().signal, accountIds), { name, data });
      storeImport(db, id, result);
      if (result.config) source = { config: result.config };
      if (result.secrets) updateSource(db, id, { secretEnc: sealSecrets(masterKey, id, result.secrets) });
    }
    saveSyncState(db, id, { checkpoint: null, lastRunAt: SYNCED, lastOkAt: SYNCED, lastError: null });
  }
}

/** Entries get their ids by chance when they are stored: the same ones instead, before anything points at them. */
function settleIds(db: Db): void {
  const change = db.prepare('UPDATE entry SET id = ? WHERE id = ?');
  const rows = db.prepare("SELECT entry.id, entry.time FROM entry JOIN account ON account.id = account_id JOIN source ON source.id = source_id WHERE source.kind IN ('raiffeisen', 'revolut', 'finanzeninvest') ORDER BY entry.time, source.kind, account.external_id, entry.external_id").all() as { id: string; time: string }[];
  for (const { id, time } of rows) change.run(idAt(time), id);
}

// ---- What the story leaves open for the tests is settled here ----

const krakenData = { ...demoSourceData.kraken, balances: demoSourceData.kraken.balances.map((balance) => (balance.asset === 'DOT' ? { ...balance, amount: dotHeld() } : balance)) };
function dotHeld(): string {
  return String(round(demoSourceData.kraken.entries.filter((entry) => entry.asset === 'DOT').reduce((sum, entry) => sum + Number(entry.amount), 0), 8));
}

function settleStory(db: Db): void {
  saveSyncState(db, demoSources.revolutx.id, { lastRunAt: SYNCED, lastOkAt: SYNCED, lastError: null });
  db.prepare("UPDATE balance_snapshot SET amount = ? WHERE account_id = ? AND asset_id = 'DOT'").run(dotHeld(), demoAccountId('kraken', 'spot'));
  for (const { outEntryId, inEntryIds } of demoTransfers.filter((transfer) => transfer.expected === 'ambiguous')) {
    inEntryIds.forEach((inEntryId, index) => setTransferLink(db, { outEntryId, inEntryId, state: index === 0 ? 'confirmed' : 'rejected' }));
  }
}

// ---- What a user adds by hand ----

/** Shops whose name says nothing. */
const CATEGORIES: Record<string, string> = { 'Dorfladen Matte': 'food', 'Verkehrsbetriebe Seeland': 'transport', 'Möbelhaus Nordlicht': 'shopping' };

function fillPlan(db: Db): void {
  saveSettings(db, { payday: PAYDAY, thirteenth: { amount: BONUS, month: 12 }, savingsAccountId: listAccounts(db).find((account) => account.externalId === IBANS.savings)!.id }, '2024-12-20');
  startPots(db, '2025-01-10');
  // Every month 800 goes there: 250 for a goal, the rest for what is always good to have.
  saveGoal(db, { id: idAt(CREATED), name: 'Safety net', main: true, refill: true }, { fromDay: '2025-01-10', target: 50_000, perMonth: 300 });
  saveGoal(db, { id: idAt(CREATED), name: 'New bike', main: false, refill: false }, { fromDay: '2025-01-10', target: 3000, perMonth: 250 });
  saveGoal(db, { id: idAt(CREATED), name: 'Three weeks in Norway', main: false, refill: false }, { fromDay: '2025-01-10', target: 6500, perMonth: 250 });
  for (const day of ['2026-04-27', '2026-08-27']) addTaxes(db, day, 600);
  const month = (party: string, name: string, amount: number, day: number, kind: 'fixed' | 'subscription' = 'fixed') => addCost(db, { party, kind, name, amount, every: 'month', next: `2026-12-${String(day).padStart(2, '0')}` }, '2025-01-10');
  month('miete seeweg', 'Rent', 1580, 1);
  month('gemeinde seedorf', 'Taxes', 560, 28);
  month('krankenkasse alpina', 'Health insurance', 408.6, 5);
  month('telekom seeland internet und mobile', 'Internet and mobile', 84, 12);
  month('fitness puls', 'Fitness', 59, 20, 'subscription');
  month('filmabend abo', 'Filmabend', 18.9, 9, 'subscription');
  month('musikstrom abo', 'Musikstrom', 12.5, 14, 'subscription');
  month('wolkenspeicher abo', 'Wolkenspeicher', 3, 17, 'subscription');
  addCost(db, { party: 'elektrizitätswerk seeland', kind: 'fixed', name: 'Electricity', amount: 195, every: 'halfyear', next: '2027-01-18' }, '2025-01-10');
  addCost(db, { party: 'haushaltversicherung talschutz', kind: 'fixed', name: 'Household insurance', amount: 286, every: 'year', next: '2027-03-10' }, '2025-01-10');
}

/** The bank's files name no shares: the demo has the statement of the depot too, so every balance can be compared. */
function addDepotStatement(db: Db): void {
  const assetId = `ISIN:${INCOME_FUND.isin}`;
  const own = allEntries(db).filter((entry) => entry.assetId === assetId);
  insertSnapshots(db, [{ accountId: own[0]!.accountId, assetId, time: SYNCED, amount: String(round(own.reduce((sum, entry) => sum + Number(entry.amount), 0), 3)), aligned: true }]);
}

function addNotes(db: Db): void {
  const entries = allEntries(db);
  const note = (text: string, words: string) => {
    const entry = entries.find((item) => item.note?.includes(text));
    if (!entry) throw new Error(`The demo has no booking "${text}"`);
    setNote(db, [entry], words);
  };
  note('Möbelhaus Nordlicht', 'New sofa, five years of guarantee');
  note('Hotel Fjordblick', 'First night of the trip to the fjords');
}

function fillTaxes(db: Db, masterKey: MasterKey): void {
  saveTaxPerson(db, { lastName: 'Muster', firstName: 'Anna', address: 'Seeweg 7', postcodeCity: '3999 Seedorf', taxId: '' });
  for (const { year, kind, name, addedAt, data } of PAPERS) addDocument(db, masterKey, year, { kind, name, data: data.toString('base64') }, new Date(addedAt));
  const lastDay = '2025-12-31';
  saveKursliste(db, {
    ...demoKursliste,
    securities: Object.fromEntries([
      [INCOME_FUND.isin, { chf: priceOn(FUND_PRICES.get(INCOME_FUND.isin)!, lastDay)!, payments: [{ before: '2025-05-20', chf: DIVIDEND }] }],
      ...ETFS.map(({ isin }) => [isin, { chf: round(priceOn(FUND_PRICES.get(isin)!, lastDay)! * priceOn(EUR_IN_CHF, lastDay)!, 2), payments: [{ before: '2025-12-31', chf: 0.84 }] }]),
    ]),
  });
}

/** On top of seedDemo. */
export async function seedHousehold(db: Db, masterKey: MasterKey): Promise<void> {
  random = mulberry32(4711);
  settleStory(db);
  storeFunds(db);
  await readBanks(db, masterKey);
  db.transaction(() => {
    settleIds(db);
    storePrices(db);
    for (const [party, category] of Object.entries(CATEGORIES)) setPartyCategory(db, party.toLowerCase(), category);
    addDepotStatement(db);
    fillPlan(db);
    addNotes(db);
    fillTaxes(db, masterKey);
  })();
}

/** Their names, before a booking brings a shorter one. */
const storeFunds = (db: Db) => insertMissingAssets(db, ETFS.map(({ isin, name }) => ({ id: `ISIN:${isin}`, symbol: name.replace(/ UCITS ETF$/, ''), name, kind: 'fund' as const, decimals: 3 })));

/**
 * The sources of the running demo: they serve what was seeded and make no network call. What the banks brought came with
 * files, so a sync of them changes nothing.
 */
export const fullDemoConnectors = Object.fromEntries(
  Object.values(connectors).map((connector) => {
    const kind = connector.kind;
    const data = kind === 'kraken' ? krakenData : kind === 'revolutx' || kind === 'onekey' ? demoSourceData[kind] : { accounts: [], balances: [], entries: [] };
    return [kind, { ...createFakeConnector(connector, data), checkSettings: undefined }];
  }),
) as Record<SourceKind, Connector>;
