// `npm run mocks`: regenerates web/src/api/mock/*.json from the real demo server.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMocks } from './mocks';

export const MOCK_DIR = fileURLToPath(new URL('../../../web/src/api/mock/', import.meta.url));

export function mockFileContent(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(MOCK_DIR, { recursive: true });
  const files = await buildMocks();
  for (const [name, value] of Object.entries(files)) writeFileSync(join(MOCK_DIR, `${name}.json`), mockFileContent(value));
  console.log(`Wrote ${Object.keys(files).length} mock files to ${MOCK_DIR}`);
}
