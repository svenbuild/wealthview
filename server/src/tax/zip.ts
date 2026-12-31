// Writes a zip of files as they are (stored: papers and photos are packed already), one after the other, so never more than
// one of them is in memory. No zip64: below 4 GB.
import { crc32 } from 'node:zlib';
import { utcToSwiss } from '@wealthview/shared';

export interface ZipFile {
  name: string;
  time: Date;
  data: () => Buffer | Promise<Buffer>;
}

/** Date and time as a zip has them: those of the clock on the wall. */
function dosTime(time: Date): [number, number] {
  const [year, month, day, hour, minute, second] = utcToSwiss(time.getTime()).split(/\D/).map(Number) as [number, number, number, number, number, number];
  return [(hour << 11) | (minute << 5) | (second >> 1), ((year - 1980) << 9) | (month << 5) | day];
}
/** The names are UTF-8. */
const UTF8 = 0x0800;

export async function* zipOf(files: ZipFile[]): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let at = 0;
  for (const { name, time, data } of files) {
    const content = await data();
    const title = Buffer.from(name, 'utf8');
    // What the local head and the directory both say.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8, 2);
    dosTime(time).forEach((value, index) => common.writeUInt16LE(value, 6 + index * 2));
    common.writeUInt32LE(crc32(content), 10);
    common.writeUInt32LE(content.length, 14);
    common.writeUInt32LE(content.length, 18);
    common.writeUInt16LE(title.length, 22);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(at, 10);
    directory.push(Buffer.from([0x50, 0x4b, 0x01, 0x02, 20, 0]), common, rest, title);
    const head = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), common, title]);
    yield head;
    yield content;
    at += head.length + content.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  yield list;
  yield end;
}
