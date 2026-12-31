// CSV files as banks write them and as Excel or another program leaves them: other letters, separators and quotes.

/** The text of a file in the encoding it has: UTF-16 or UTF-8 when it says so or fits, else the one of Windows. */
export function textOf(data: Uint8Array): string {
  const marked = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : null;
  if (marked) return new TextDecoder(marked).decode(data);
  try {
    // A mark at the start (BOM) is left out by itself.
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('windows-1252').decode(data);
  }
}

/** The separator of the head line: the one it has most of. */
const separatorOf = (head: string) => [';', ',', '\t'].reduce((best, item) => (head.split(item).length > head.split(best).length ? item : best));

/**
 * The cells of every line, empty lines left out. A cell in quotes can hold separators, line breaks and doubled quotes;
 * one that only starts with a quote (banks do not always double them) is taken as it stands.
 */
export function rowsOf(text: string): string[][] {
  const separator = separatorOf(text.slice(0, text.search(/[\r\n]|$/)));
  const quoted = /"((?:[^"]|"")*)"(?=[\t;,\r\n]|$)/y;
  const plain = new RegExp(`[^${separator}\\r\\n]*`, 'y');
  const rows: string[][] = [];
  let row: string[] = [];
  for (let at = 0; at <= text.length; ) {
    quoted.lastIndex = at;
    const whole = text[at] === '"' ? quoted.exec(text) : null;
    const end = whole ? quoted.lastIndex : at;
    if (whole && (end === text.length || [separator, '\r', '\n'].includes(text[end]!))) {
      row.push(whole[1]!.replaceAll('""', '"'));
      at = end;
    } else {
      plain.lastIndex = at;
      row.push(plain.exec(text)![0]);
      at = plain.lastIndex;
    }
    if (text[at] === separator) at++;
    else {
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      at += text.startsWith('\r\n', at) ? 2 : 1;
    }
  }
  return rows;
}

/** "2026-05-04 00:00:00.0", or "04.05.2026" as Excel writes it: the day; null for anything else. */
export function dayOfCell(text: string): string | null {
  const [, year, month, day] = /^(\d{4})-(\d\d)-(\d\d)\b/.exec(text) ?? [];
  const [, day2, month2, year2] = /^(\d\d?)\.(\d\d?)\.(\d{4})\b/.exec(text) ?? [];
  const found = year ? `${year}-${month}-${day}` : year2 ? `${year2}-${month2!.padStart(2, '0')}-${day2!.padStart(2, '0')}` : null;
  return found && new Date(`${found}T00:00:00Z`).toJSON()?.slice(0, 10) === found ? found : null;
}

/** What to do with a file another program changed. */
export const TAKE_ORIGINAL = 'Excel and similar programs change days and numbers when they save. Use the file as it was downloaded, without opening it first.';
