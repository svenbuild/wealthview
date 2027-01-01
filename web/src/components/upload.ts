// Files the user picks for a source: read here and sent one after the other.
import { MAX_SOURCE_FILE_MB, type SourceDto } from '@wealthview/shared';
import { apiRequest } from '../api/client';
import { formatCount } from './format';

/** The file as the server takes it (base64). */
export async function asUpload(file: File): Promise<{ name: string; data: string }> {
  const address = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(`${file.name} cannot be read`));
    reader.readAsDataURL(file);
  });
  return { name: file.name, data: address.slice(address.indexOf(',') + 1) };
}

/** Runs the request for a file; what went wrong starts with its name. */
export async function withFile<T>(file: File, request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    throw new Error(`${file.name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

const addedText = (added: number) => (added === 0 ? 'Nothing new, all entries were already there.' : `${formatCount(added)} new ${added === 1 ? 'entry' : 'entries'} imported.`);

/** Into this source; without one the server finds out whose each file is, and makes the sources it takes. */
export async function importAny(files: File[], source: SourceDto | null): Promise<{ sources: SourceDto[]; text: string }> {
  const sources = new Map<string, SourceDto>();
  let added = 0;
  for (const file of files) {
    if (file.size === 0) throw new Error(`${file.name}: The file is empty`);
    if (file.size > MAX_SOURCE_FILE_MB * 1024 * 1024) throw new Error(`${file.name}: The file is larger than ${MAX_SOURCE_FILE_MB} MB`);
    const body = await asUpload(file);
    const answer = await withFile(file, () => (source ? apiRequest('importSource', { params: { sourceId: source.id }, body }) : apiRequest('importFile', { body })));
    sources.set(answer.source.id, answer.source);
    added += answer.added;
  }
  const names = [...sources.values()].map((item) => item.name).join(', ');
  return { sources: [...sources.values()], text: source ? addedText(added) : `${names}: ${addedText(added)}` };
}

export const importFiles = async (source: SourceDto, files: File[]): Promise<string> => (await importAny(files, source)).text;
