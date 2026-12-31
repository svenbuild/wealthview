// Vitest global setup of the server tests: one empty data folder per run, removed afterwards. Test configs use it
// (TEST_DATA_DIR in testServer.ts), so files the code under test writes there (e.g. a nightly backup) never leak
// into a later run.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'wealthview-test-'));
  process.env.WV_TEST_DATA_DIR = dir;
  return () => rmSync(dir, { recursive: true, force: true });
}
