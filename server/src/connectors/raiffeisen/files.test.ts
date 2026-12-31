import { expect, it } from 'vitest';
import { readCsv } from './files';
import { csvOf, IBANS } from './testing';

it('reads a very long file in one go', () => {
  const lines = Array.from({ length: 60_000 }, () => ({ day: '2026-05-04', text: 'Einkauf', amount: 1 }));
  const started = performance.now();
  expect(readCsv(csvOf(IBANS.private, 0, lines)).get(IBANS.private)).toHaveLength(60_000);
  // Every line copied all lines before it: over ten seconds in which the server answered nobody.
  expect(performance.now() - started).toBeLessThan(3000);
});
