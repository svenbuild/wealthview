import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { lockDatabase } from './lock';

let folder: string;
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), 'wv-lock-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it('refuses a second server on the same database, and leaves nothing in the way when the first was killed', async () => {
  const path = join(folder, 'wealthview.db');
  const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
  const script = `const db = require(${JSON.stringify(sqlite)})(process.argv[1]); db.exec('BEGIN IMMEDIATE'); console.log('held'); setInterval(() => {}, 1000);`;
  const first = spawn(process.execPath, ['-e', script, `${path}.lock`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(first.stdout, 'data');
  expect(() => lockDatabase(path, 'Another WealthView is running')).toThrow('Another WealthView is running');
  first.kill('SIGKILL');
  await once(first, 'exit');
  lockDatabase(path, 'Another WealthView is running')();
});

it('holds until it is released, also when nobody keeps the returned function', async () => {
  const path = join(folder, 'wealthview.db');
  lockDatabase(path, 'taken');
  // An open database nobody points to is closed when the memory is cleaned up.
  setFlagsFromString('--expose_gc');
  const cleanUp = runInNewContext('gc') as () => void;
  for (let i = 0; i < 5; i += 1) {
    cleanUp();
    await new Promise((resolve) => setImmediate(resolve));
  }
  expect(() => lockDatabase(path, 'taken')).toThrow('taken');
});
