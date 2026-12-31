// Test helpers of the tax export: zips, the Kursliste sample (made-up values) and a small database with a year end.
import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync, inflateSync } from 'node:zlib';
import { dayRange, type RawEntry } from '@wealthview/shared';
import type { Db } from '../db/db';
import { memoryDb } from '../db/testing';
import { setBackfillComplete, upsertAccount } from '../db/repo/accounts';
import { insertMissingAssets } from '../db/repo/assets';
import { upsertEntries } from '../db/repo/entries';
import { upsertDailyPrices } from '../db/repo/prices';
import { insertSource } from '../db/repo/sources';
import { recomputeAll } from '../sync/recompute';

export const SAMPLE = readFileSync(new URL('./__fixtures__/kursliste-sample.xml', import.meta.url));

/** A zip of files, deflated or stored (what ICTax sends: kursliste_<year>.zip). */
export function makeZip(files: { name: string; data: Buffer; stored?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const packed = file.stored ? file.data : deflateRawSync(file.data);
    const name = Buffer.from(file.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(file.stored ? 0 : 8, 8);
    local.writeUInt32LE(crc32(file.data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(file.stored ? 0 : 8, 10);
    central.writeUInt32LE(crc32(file.data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export const sampleZip = () => makeZip([{ name: 'kursliste-2.2.0.xsd', data: Buffer.from('<xs:schema/>') }, { name: 'kursliste_2025.xml', data: SAMPLE }]);


/**
 * A database around the turn of the year 2025/2026 (Swiss time is UTC+1 in winter): Kraken buys and earns BTC and
 * sends some to the OneKey wallet at 23:00 Swiss time on 31.12.2025; it arrives at 00:30 on 1.1.2026, which is still
 * 31.12. in UTC. Entries sit right at both year bounds. Returns the database after a recompute.
 */
export function yearEndDb(): Db {
  const db = memoryDb();
  const source = (id: string, kind: 'kraken' | 'onekey', name: string) =>
    insertSource(db, { id, kind, name, config: {}, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2024-01-01T00:00:00.000Z' });
  source('kraken', 'kraken', 'Kraken');
  source('onekey', 'onekey', 'OneKey');
  const spot = upsertAccount(db, 'kraken', { externalId: 'spot', name: 'Kraken Spot', type: 'exchange', chain: null, historyComplete: true });
  const wallet = upsertAccount(db, 'onekey', { externalId: 'btc', name: 'OneKey Bitcoin', type: 'wallet', chain: 'btc', historyComplete: true });
  for (const account of [spot, wallet]) setBackfillComplete(db, account.id, true);
  insertMissingAssets(db, [
    { id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 },
    { id: 'CHF', symbol: 'CHF', name: 'Swiss franc', kind: 'fiat', decimals: 2 },
  ]);
  const entry = (externalId: string, time: string, kind: RawEntry['kind'], asset: string, amount: string, groupId = externalId, txHash?: string): RawEntry => ({
    accountExternalId: 'x',
    externalId,
    time,
    groupId,
    kind,
    asset,
    amount,
    txHash,
    raw: null,
  });
  upsertEntries(db, spot.id, [
    entry('deposit', '2024-06-01T10:00:00.000Z', 'deposit', 'CHF', '10000'),
    // 31.12.2024 23:30 Swiss time: still 2024.
    entry('buy-chf', '2024-12-31T22:30:00.000Z', 'trade', 'CHF', '-5000', 'buy'),
    entry('buy-btc', '2024-12-31T22:30:00.000Z', 'trade', 'BTC', '0.1', 'buy'),
    entry('buy-fee', '2024-12-31T22:30:00.000Z', 'fee', 'CHF', '-10', 'buy'),
    // 1.1.2025 00:00 Swiss time: the first moment of 2025.
    entry('reward-first', '2024-12-31T23:00:00.000Z', 'income', 'BTC', '0.001'),
    entry('buy2-chf', '2025-06-01T10:00:00.000Z', 'trade', 'CHF', '-2500', 'buy2'),
    entry('buy2-btc', '2025-06-01T10:00:00.000Z', 'trade', 'BTC', '0.05', 'buy2'),
    // 31.12.2025 23:00 Swiss time: sent to the wallet.
    entry('send', '2025-12-31T22:00:00.000Z', 'withdrawal', 'BTC', '-0.02', 'send', 'btc:year-end'),
    // 31.12.2025 23:59:59 Swiss time: the last moment of 2025.
    entry('reward-last', '2025-12-31T22:59:59.000Z', 'income', 'BTC', '0.002'),
    // 1.1.2026 00:00 and 00:30 Swiss time: 2026, although UTC still says 31.12.
    entry('reward-next', '2025-12-31T23:00:00.000Z', 'income', 'BTC', '0.003'),
    entry('reward-later', '2025-12-31T23:30:00.000Z', 'income', 'BTC', '0.004'),
  ]);
  upsertEntries(db, wallet.id, [entry('receive', '2025-12-31T23:30:00.000Z', 'deposit', 'BTC', '0.02', 'receive', 'btc:year-end')]);
  upsertDailyPrices(
    db,
    dayRange('2024-05-01', '2026-01-10').map((day) => ({ assetId: 'BTC', day, chf: day < '2025-01-01' ? 50_000 : 60_000, provider: 'test' })),
  );
  recomputeAll(db, YEAR_END_TODAY);
  return db;
}

/** The "today" of yearEndDb. */
export const YEAR_END_TODAY = '2026-01-10';

/**
 * The text of a PDF made with the standard fonts (the Steuerauszug), one line per text run: the page streams are
 * inflated and the hex strings of each TJ array joined and read as WinAnsi.
 */
export function pdfText(pdf: Buffer): string {
  const source = pdf.toString('latin1');
  // WinAnsi is Latin-1 plus these codes in 0x80-0x9f (the ones the document can hold).
  const extra: Record<string, string> = { '\u0080': '€', '\u0085': '…', '\u0091': '‘', '\u0092': '’', '\u0093': '“', '\u0094': '”', '\u0095': '•', '\u0096': '–', '\u0097': '—' };
  const lines: string[] = [];
  for (const match of source.matchAll(/stream\r?\n/g)) {
    const end = source.indexOf('endstream', match.index);
    let content: string;
    try {
      content = inflateSync(pdf.subarray(match.index + match[0].length, end)).toString('latin1');
    } catch {
      continue;
    }
    for (const run of content.matchAll(/\[([^\]]*)\] TJ/g)) {
      const hex = [...run[1]!.matchAll(/<([0-9a-f]*)>/gi)].map((part) => part[1]).join('');
      lines.push(Buffer.from(hex, 'hex').toString('latin1').replace(/[\u0080-\u009f]/g, (char) => extra[char] ?? char));
    }
  }
  return lines.join('\n');
}
