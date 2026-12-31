import type { RawAsset, RawEntry } from '@wealthview/shared';

/**
 * Entries of one account up to a block height. Chunks never cut a block, so every tx group is complete, and
 * `height` is the last block whose entries are all emitted (the account's checkpoint).
 */
export interface Chunk {
  entries: RawEntry[];
  height: number;
  /** Last block read so far; below `height` while an EVM re-read of older blocks runs. A resume continues after it. */
  scanned: number;
  assets: RawAsset[];
  /** The module's own numbers to store with this chunk (Bitcoin: the address tx counts, on a wallet's last chunk). */
  state?: Record<string, number>;
}

/** Highest block with at least `minConfirmations` (the tip block has 1 confirmation). */
export function finalHeight(tip: number, minConfirmations: number): number {
  return tip - minConfirmations + 1;
}
