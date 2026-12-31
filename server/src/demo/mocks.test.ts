import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OverviewResponse } from '@wealthview/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildMocks } from './mocks';
import { MOCK_DIR, mockFileContent } from './writeMocks';

describe('static web mocks', () => {
  let files: Record<string, unknown>;
  beforeAll(async () => {
    files = await buildMocks();
  }, 60_000);

  it('match the committed files in web/src/api/mock (run `npm run mocks` after changing the story, engine or API)', () => {
    for (const [name, value] of Object.entries(files)) {
      expect(readFileSync(join(MOCK_DIR, `${name}.json`), 'utf8'), name).toBe(mockFileContent(value));
    }
  });

  it('cover both display currencies with currency-specific numbers', () => {
    const chf = files['overview.CHF'] as { currency: string; tiles: { netWorth: number } };
    const usd = files['overview.USD'] as { currency: string; tiles: { netWorth: number } };
    expect(chf.currency).toBe('CHF');
    expect(usd.currency).toBe('USD');
    // USD is worth less than CHF over the demo period, so the USD net worth is higher.
    expect(usd.tiles.netWorth).toBeGreaterThan(chf.tiles.netWorth);
  });

  it('tell the demo story: total P/L equals value minus net invested', () => {
    const overview = files['overview.CHF'] as OverviewResponse;
    expect(overview.tiles.totalPnl.value).toBeCloseTo(overview.tiles.netWorth - overview.tiles.netInvested, 1);
  });

});
