// A made-up file of the size and shape of the ESTV Kursliste 2025 (a zip of 42 MB with one XML of 409 MB) for the
// benchmark "kursliste".
import { randomFrom } from './depot.mjs';
import { createDeflateRaw, crc32 } from 'node:zlib';

const BLOCK_BYTES = 8 * 1024 * 1024;
const BLOCKS = 51;

function xmlBlock(random) {
  const number = (max) => Math.floor(random() * max);
  const letters = (count) => Array.from({ length: count }, () => String.fromCharCode(97 + number(26))).join('');
  // Numbers and names repeat, so the file packs about ten to one like the real one.
  const some = (count, make) => {
    const list = Array.from({ length: count }, make);
    return () => list[number(count)];
  };
  const id = some(150, () => String(100_000_000 + number(9e8)));
  const money = some(150, () => (random() * 900).toFixed(4));
  const name = some(200, () => `${letters(8 + number(20))} ${letters(6)}`);
  const rows = [];
  let size = 0;
  while (size < BLOCK_BYTES) {
    const payments = Array.from({ length: number(4) }, () => `<payment id="${id()}" paymentDate="2025-0${1 + number(9)}-1${number(10)}" currency="${random() < 0.5 ? 'USD' : 'EUR'}" paymentValue="${money()}" exchangeRate="0.792" paymentValueCHF="${money()}"/>`).join('\n');
    const row = `<share id="${id()}" valorNumber="${id()}" isin="US${id()}" securityName="${name()}" securityGroup="SHARE" currency="USD" nominalValue="1" country="US" institutionId="${id()}">\n${payments}\n<yearend id="${id()}" quotationType="PIECE" taxValue="${money()}" taxValueCHF="${money()}"/>\n</share>\n`;
    rows.push(row);
    size += row.length;
  }
  return Buffer.from(rows.join(''), 'latin1');
}

/** A zip with one deflated XML file. */
export async function makeKurslisteZip(year) {
  const random = randomFrom(11);
  const coins = Array.from({ length: 82 }, (_, index) => `<currencyNote id="${index}" valorNumber="${9_000_000 + index}" securityType="CURRNOTE.TOKEN" securityAppendix="C${index}" securityName="Coin &amp; ${index}"><yearend id="1" quotationType="PIECE" taxValue="1" taxValueCHF="${(random() * 1000).toFixed(6)}"/></currencyNote>\n`);
  const rates = Array.from({ length: 166 }, (_, index) => `<exchangeRateYearEnd currency="X${index}" year="${year}" denomination="${index % 3 ? 1 : 100}" value="${(random() * 2).toFixed(5)}"/>\n`);
  const block = xmlBlock(random);
  const deflate = createDeflateRaw({ level: 6 });
  const parts = [];
  deflate.on('data', (part) => parts.push(part));
  const done = new Promise((resolve, reject) => deflate.once('end', resolve).once('error', reject));
  let crc = 0;
  let size = 0;
  const write = async (data) => {
    crc = crc32(data, crc);
    size += data.length;
    if (!deflate.write(data)) await new Promise((resolve) => deflate.once('drain', resolve));
  };
  await write(Buffer.from(`<?xml version="1.0" encoding="ISO-8859-1"?>\n<kursliste xmlns="http://xmlns.estv.admin.ch/ictax/2.2.0/kursliste" version="2.2.0.0" year="${year}">\n`, 'latin1'));
  for (let index = 0; index < BLOCKS; index++) {
    await write(block);
    await write(Buffer.from((index < BLOCKS - 1 ? coins.slice(index * 2, index * 2 + 2) : [...coins.slice((BLOCKS - 1) * 2), ...rates]).join(''), 'latin1'));
  }
  await write(Buffer.from('</kursliste>\n', 'latin1'));
  deflate.end();
  await done;
  const data = Buffer.concat(parts);
  const name = Buffer.from(`kursliste_${year}.xml`);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return { zip: Buffer.concat([local, name, data, central, name, end]), xmlBytes: size };
}
