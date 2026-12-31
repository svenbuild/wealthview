// Transfer matcher (DESIGN.md 2.2): confirmed links, hash match, amount match, leftovers, review list, rejections.
// BTC is 10'000 CHF on every day used here, so every value is quantity x 10'000.
import { describe, expect, it } from 'vitest';
import { TRANSIT_ACCOUNT_ID, type TransferLink } from '@wealthview/shared';
import { cpuTimeOf, entry, positionsOn, prices, realizedPnl, run, sum } from './__fixtures__/builder';
import type { EngineEntry } from './index';

const BTC_PRICES = prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 10_000, '2025-01-03': 10_000, '2025-01-04': 10_000 } });

const out = (id: string, account: string, time: string, amount: string, txHash?: string) =>
  entry({ id, account, time, kind: 'withdrawal', asset: 'BTC', amount: `-${amount}`, txHash });
const incoming = (id: string, account: string, time: string, amount: string, txHash?: string) =>
  entry({ id, account, time, kind: 'deposit', asset: 'BTC', amount, txHash });
/** Every account starts with 5 BTC, deposited long before (ids start with "seed" so they never match). */
const seed = ['A', 'B', 'K', 'W', 'V'].map((account) => incoming(`seed-${account}`, account, '2025-01-01T00:00:00Z', '5'));

function match(entries: EngineEntry[], links: TransferLink[] = []) {
  const result = run([...seed, ...entries], { today: '2025-01-04', prices: BTC_PRICES, links });
  const flows = result.flows.filter((flow) => !flow.entryId.startsWith('seed'));
  return { result, meta: result.meta, flows: flows.map((flow) => [flow.entryId, flow.kind, flow.quantity]) };
}

/** Every open question: the withdrawal that asks and the deposits it asks about, by withdrawal. */
const questions = (meta: ReturnType<typeof match>['meta']) => meta.reviewCandidates.map((item) => [item.outEntryId, item.inEntryIds]).sort();

describe('confirmed links', () => {
  it('are applied first, before a hash match', () => {
    // w1 and r1 share a hash, but the user confirmed w1 -> r2: r1 stays an external deposit.
    const { meta, flows, result } = match(
      [out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:h1'), incoming('r1', 'W', '2025-01-02T10:10:00Z', '1', 'btc:h1'), incoming('r2', 'V', '2025-01-02T10:20:00Z', '1')],
      [{ outEntryId: 'w1', inEntryId: 'r2', state: 'confirmed' }],
    );
    expect(meta.autoLinks).toEqual([]);
    expect(flows).toEqual([['r1', 'deposit', '1']]);
    expect(positionsOn(result, '2025-01-02')['V|BTC']!.quantity).toBe('6');
  });

  it('book more received than sent as an external deposit', () => {
    // Confirmed 1 BTC out -> 1.2 BTC in: 1 BTC moves, the extra 0.2 BTC is a deposit at 2'000.
    const { flows, result } = match(
      [out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:a'), incoming('r1', 'W', '2025-01-02T11:00:00Z', '1.2', 'btc:b')],
      [{ outEntryId: 'w1', inEntryId: 'r1', state: 'confirmed' }],
    );
    expect(flows).toEqual([['r1', 'deposit', '0.2']]);
    expect(result.flows.find((flow) => flow.entryId === 'r1')!.value).toBe(2_000);
  });

  it('skip a link whose entries are no longer a pair', () => {
    // The user changed r1 to income after confirming: the link is ignored, both are booked by their kinds.
    const { flows } = match(
      [out('w1', 'A', '2025-01-02T10:00:00Z', '1'), entry({ id: 'r1', account: 'W', time: '2025-01-02T11:00:00Z', kind: 'income', asset: 'BTC', amount: '1' })],
      [{ outEntryId: 'w1', inEntryId: 'r1', state: 'confirmed' }],
    );
    expect(flows).toEqual([
      ['w1', 'withdrawal', '1'],
      ['r1', 'income', '1'],
    ]);
  });
});

describe('hash match', () => {
  it('books a small leftover as network fee and a large one as withdrawal', () => {
    // h: 1 out, 0.998 in -> leftover 0.002 <= max(fee 0, 0.5 % x 1 = 0.005): network fee.
    // g: 1 out, 0.9 in -> leftover 0.1 > 0.005: stays an external withdrawal of 0.1.
    const { meta, flows } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:h'),
      incoming('r1', 'W', '2025-01-02T10:30:00Z', '0.998', 'btc:h'),
      out('w2', 'B', '2025-01-03T10:00:00Z', '1', 'btc:g'),
      incoming('r2', 'V', '2025-01-03T10:30:00Z', '0.9', 'btc:g'),
    ]);
    expect(meta.autoLinks).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1'], method: 'hash', leftover: '0.002', leftoverAs: 'fee' },
      { outEntryId: 'w2', inEntryIds: ['r2'], method: 'hash', leftover: '0.1', leftoverAs: 'withdrawal' },
    ]);
    expect(flows).toEqual([
      ['w1', 'fee_network', '0.002'],
      ['w2', 'withdrawal', '0.1'],
    ]);
  });

  it('links every deposit of a batched transaction', () => {
    // One withdrawal of 1 BTC pays 0.6 to W and 0.4 to V in the same transaction: both linked, nothing left over.
    const { meta, flows, result } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:batch'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '0.6', 'btc:batch'),
      incoming('r2', 'V', '2025-01-02T10:05:00Z', '0.4', 'btc:batch'),
    ]);
    expect(meta.autoLinks).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1', 'r2'], method: 'hash', leftover: '0', leftoverAs: 'none' }]);
    expect(flows).toEqual([]);
    expect(positionsOn(result, '2025-01-02')).toMatchObject({ 'A|BTC': { quantity: '4' }, 'W|BTC': { quantity: '5.6' }, 'V|BTC': { quantity: '5.4' } });
  });

  it('sends deposits summing to more than out to the review list', () => {
    const { meta } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:x'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '0.6', 'btc:x'),
      incoming('r2', 'V', '2025-01-02T10:05:00Z', '0.6', 'btc:x'),
    ]);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1', 'r2'] }]);
  });

  it('never matches two different hashes', () => {
    const { meta, flows } = match([out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:a'), incoming('r1', 'W', '2025-01-02T10:10:00Z', '1', 'btc:b')]);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([]);
    expect(flows).toEqual([
      ['w1', 'withdrawal', '1'],
      ['r1', 'deposit', '1'],
    ]);
  });

  it('accepts a deposit up to 1 h before the withdrawal and replays out first', () => {
    // r1 is 30 min before w1 (clock skew): linked. The pair is one step at the out time, out leg first, so the
    // deposit never sees an empty transit (no extra deposit booked) and A ends with 4 BTC, W with 6.
    const { meta, flows, result } = match([out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:s'), incoming('r1', 'W', '2025-01-02T09:30:00Z', '1', 'btc:s')]);
    expect(meta.autoLinks).toMatchObject([{ outEntryId: 'w1', inEntryIds: ['r1'], method: 'hash' }]);
    expect(flows).toEqual([]);
    expect(positionsOn(result, '2025-01-02')).toMatchObject({ 'A|BTC': { quantity: '4' }, 'W|BTC': { quantity: '6' } });
    expect(positionsOn(result, '2025-01-02')[`${TRANSIT_ACCOUNT_ID}|BTC`]).toBeUndefined();
    // 2 h before is too early.
    expect(match([out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:s'), incoming('r1', 'W', '2025-01-02T08:00:00Z', '1', 'btc:s')]).meta.autoLinks).toEqual([]);
  });
});

describe('amount match', () => {
  it('follows the tolerance rule max(reported fee, 0.5 % of out)', () => {
    const single = (inAmount: string, fee?: string) =>
      match([
        out('w1', 'K', '2025-01-02T10:00:00Z', '1'),
        ...(fee ? [entry({ id: 'w1-fee', group: 'w1', account: 'K', time: '2025-01-02T10:00:00Z', kind: 'fee', asset: 'BTC', amount: `-${fee}` })] : []),
        incoming('r1', 'W', '2025-01-02T11:00:00Z', inAmount, 'btc:t'),
      ]).meta.autoLinks;
    // No reported fee: tolerance 0.005. 0.996 in -> leftover 0.004 fits; 0.994 -> 0.006 does not.
    expect(single('0.996')).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1'], method: 'amount', leftover: '0.004', leftoverAs: 'fee' }]);
    expect(single('0.994')).toEqual([]);
    // Reported fee 0.01 raises the tolerance: 0.991 in -> leftover 0.009 fits.
    expect(single('0.991', '0.01')).toMatchObject([{ leftover: '0.009', leftoverAs: 'fee' }]);
    // More in than out never matches by amount.
    expect(single('1.001')).toEqual([]);
  });

  it('takes deposits within 48 h after the withdrawal only', () => {
    const at = (time: string) => match([out('w1', 'K', '2025-01-01T10:00:00Z', '1'), incoming('r1', 'W', time, '1')]).meta.autoLinks;
    expect(at('2025-01-03T10:00:00Z')).toHaveLength(1);
    expect(at('2025-01-03T10:01:00Z')).toEqual([]);
    expect(at('2025-01-01T09:59:00Z')).toEqual([]);
  });

  it('gives the deposit to the closest withdrawal, each entry used once', () => {
    // w1 at 10:00 and w2 at 10:30 both fit r1 at 10:40; w2 is closer. w1 then takes r2 at 15:00.
    const { meta } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '1'),
      out('w2', 'B', '2025-01-02T10:30:00Z', '1'),
      incoming('r1', 'W', '2025-01-02T10:40:00Z', '1'),
      incoming('r2', 'V', '2025-01-02T15:00:00Z', '1'),
    ]);
    expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds])).toEqual([
      ['w1', ['r2']],
      ['w2', ['r1']],
    ]);
  });

  it('leaves an ambiguous pair unmatched and lists it for review', () => {
    // Two equal deposits at the same distance: the user decides; meanwhile all three are external flows.
    const { meta, flows } = match([
      out('w1', 'K', '2025-01-02T10:00:00Z', '1'),
      incoming('r1', 'W', '2025-01-02T10:30:00Z', '1'),
      incoming('r2', 'V', '2025-01-02T10:30:00Z', '1'),
    ]);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1', 'r2'] }]);
    expect(flows.map((flow) => flow[1])).toEqual(['withdrawal', 'deposit', 'deposit']);
  });

  it('lists a tie of two withdrawals for one deposit for review', () => {
    // w1 and w2 are at the same time; r1 fits both equally.
    const { meta } = match([out('w1', 'A', '2025-01-02T10:00:00Z', '1'), out('w2', 'B', '2025-01-02T10:00:00Z', '1'), incoming('r1', 'W', '2025-01-02T10:30:00Z', '1')]);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1'] },
      { outEntryId: 'w2', inEntryIds: ['r1'] },
    ]);
  });

  it('never matches the same account', () => {
    expect(match([out('w1', 'A', '2025-01-02T10:00:00Z', '1'), incoming('r1', 'A', '2025-01-02T10:30:00Z', '1')]).meta.autoLinks).toEqual([]);
  });
});

describe('rejected links', () => {
  it('are never matched again, by amount or by hash', () => {
    const rejected: TransferLink[] = [
      { outEntryId: 'w1', inEntryId: 'r1', state: 'rejected' },
      { outEntryId: 'w2', inEntryId: 'r2', state: 'rejected' },
    ];
    const { meta, flows } = match(
      [
        out('w1', 'K', '2025-01-02T10:00:00Z', '1'),
        incoming('r1', 'W', '2025-01-02T10:30:00Z', '1'),
        // More than 48 h later, so w1 cannot take r2 by amount.
        out('w2', 'A', '2025-01-04T12:00:00Z', '1', 'btc:r'),
        incoming('r2', 'V', '2025-01-04T12:05:00Z', '1', 'btc:r'),
      ],
      rejected,
    );
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([]);
    expect(flows.map((flow) => flow[1])).toEqual(['withdrawal', 'deposit', 'withdrawal', 'deposit']);
  });

  it('leave the other candidates matchable', () => {
    // w1 -> r1 rejected; r2 (an hour later) is then the only candidate.
    const { meta } = match(
      [out('w1', 'K', '2025-01-02T10:00:00Z', '1'), incoming('r1', 'W', '2025-01-02T10:30:00Z', '1'), incoming('r2', 'V', '2025-01-02T11:30:00Z', '1')],
      [{ outEntryId: 'w1', inEntryId: 'r1', state: 'rejected' }],
    );
    expect(meta.autoLinks.map((link) => link.inEntryIds)).toEqual([['r2']]);
  });
});

describe('oversold transfers', () => {
  it('flag the sender and carry the missing part at cost 0, without a flow', () => {
    // A holds 5 BTC (cost 50'000) but sends 6 (history missing): 5 move via transit, A is flagged, the 6th BTC
    // arrives at cost 0 like the excess of an oversold sale. Invested capital does not change.
    const { meta, flows, result } = match([out('w1', 'A', '2025-01-02T10:00:00Z', '6'), incoming('r1', 'W', '2025-01-02T11:00:00Z', '6', 'btc:o')]);
    expect(meta.autoLinks).toHaveLength(1);
    expect(meta.oversold).toEqual([{ accountId: 'A', assetId: 'BTC', quantity: '1', firstTime: '2025-01-02T10:00:00Z', firstEntryId: 'w1' }]);
    expect(flows).toEqual([]);
    // V jumps by the unknown coin without a flow: not a valid return day.
    expect(meta.invalidReturnDays).toEqual(['2025-01-02']);
    // Pool: 25 BTC deposited (cost 250'000) + 1 BTC at cost 0 = 26 BTC at 250'000; W holds 11 of them.
    expect(positionsOn(result, '2025-01-02')['W|BTC']).toEqual({ quantity: '11', value: 110_000, cost: expect.closeTo((11 * 250_000) / 26, 6) });
  });
});

describe('ties and withdrawals that cannot take a deposit', () => {
  it('lists every option of every withdrawal in a tie of two withdrawals and two deposits', () => {
    const { meta } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '1'),
      out('w2', 'B', '2025-01-02T10:00:00Z', '1'),
      incoming('r1', 'W', '2025-01-02T10:30:00Z', '1'),
      incoming('r2', 'V', '2025-01-02T10:30:00Z', '1'),
    ]);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1', 'r2'] },
      { outEntryId: 'w2', inEntryIds: ['r1', 'r2'] },
    ]);
  });

  it('ignores a same-hash withdrawal that cannot take the deposit', () => {
    // w2 is 1.5 h after the deposit (more than the 1 h skew), so only w1 is a candidate: a plain hash match.
    const { meta } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:same'),
      out('w2', 'B', '2025-01-02T12:00:00Z', '1', 'btc:same'),
      incoming('r1', 'W', '2025-01-02T10:30:00Z', '1', 'btc:same'),
    ]);
    expect(meta.autoLinks).toMatchObject([{ outEntryId: 'w1', inEntryIds: ['r1'], method: 'hash' }]);
    expect(meta.reviewCandidates).toEqual([]);
  });
});

describe('withdrawals that do not compete, large ties', () => {
  it('links same-hash withdrawals whose deposits do not compete', () => {
    // One transaction: A sends 1 BTC to B, B sends 2 BTC to A. Each withdrawal has exactly one eligible deposit.
    const { meta } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:both'),
      out('w2', 'B', '2025-01-02T10:00:00Z', '2', 'btc:both'),
      incoming('r1', 'A', '2025-01-02T10:05:00Z', '2', 'btc:both'),
      incoming('r2', 'B', '2025-01-02T10:05:00Z', '1', 'btc:both'),
    ]);
    expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds])).toEqual([
      ['w1', ['r2']],
      ['w2', ['r1']],
    ]);
    expect(meta.reviewCandidates).toEqual([]);
  });

  it('resolves a large tie quickly', () => {
    // 300 withdrawals and 300 deposits at the same times: one tie of 90'000 pairs, every withdrawal reviewed.
    const entries = Array.from({ length: 300 }, (_, index) => [
      out(`w${String(index).padStart(3, '0')}`, index % 2 ? 'A' : 'B', '2025-01-02T10:00:00Z', '0.001'),
      incoming(`r${String(index).padStart(3, '0')}`, index % 2 ? 'W' : 'V', '2025-01-02T10:30:00Z', '0.001'),
    ]).flat();
    const { result, ms } = cpuTimeOf(() => match(entries));
    const { meta } = result;
    expect(ms).toBeLessThan(2_000);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toHaveLength(300);
    expect(meta.reviewCandidates[0]!.inEntryIds).toHaveLength(300);
  });
});

describe('competing same-hash withdrawals', () => {
  it('reviews only the withdrawals that compete for a deposit', () => {
    // One hash: w1 and w2 (A) both fit r1 (W); w3 (W) fits only r2 (A), so w3 -> r2 links by itself.
    const { meta } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '1', 'btc:mix'),
      out('w2', 'A', '2025-01-02T10:00:00Z', '1', 'btc:mix'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:mix'),
      out('w3', 'W', '2025-01-02T12:00:00Z', '2', 'btc:mix'),
      incoming('r2', 'A', '2025-01-02T12:05:00Z', '2', 'btc:mix'),
    ]);
    expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds])).toEqual([['w3', ['r2']]]);
    expect(meta.reviewCandidates).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1'] },
      { outEntryId: 'w2', inEntryIds: ['r1'] },
    ]);
  });
});

describe('a chain of transfers in one block', () => {
  it('books a same-block chain A -> B -> C in funding order, whatever the ids', () => {
    // Only A holds 1 BTC. Both transfers confirm in one block (same time); "a-out-B" sorts before "z-out-A" by id,
    // but B can only send what A paid in: C ends with 1 BTC, B with nothing, no oversold account.
    const time = '2025-01-02T10:00:00Z';
    const result = run(
      [
        incoming('d1', 'A', '2025-01-01T00:00:00Z', '1'),
        out('z-out-A', 'A', time, '1', 'btc:ab'),
        incoming('in-B', 'B', time, '1', 'btc:ab'),
        out('a-out-B', 'B', time, '1', 'btc:bc'),
        incoming('in-C', 'V', time, '1', 'btc:bc'),
      ],
      { today: '2025-01-02', prices: BTC_PRICES },
    );
    expect(result.meta.autoLinks).toHaveLength(2);
    expect(result.meta.oversold).toEqual([]);
    expect(positionsOn(result, '2025-01-02')).toEqual({ 'V|BTC': { quantity: '1', value: 10_000, cost: 10_000 } });
  });
});

describe('a wallet that is connected after its deposits happened', () => {
  // BTC bought on an exchange, later sent to a hardware wallet that is not
  // connected yet. Exchange K starts with 1 BTC bought at 10'000; BTC is 15'000 when it is sent and 20'000 today.
  const PRICES = prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 15_000, '2025-01-03': 20_000, '2025-01-04': 20_000 } });
  const bought = entry({ id: 'buy', account: 'K', time: '2025-01-01T08:00:00Z', kind: 'deposit', asset: 'BTC', amount: '1' });
  const withdrawals = (txHash?: string) => [
    // The exchange withdrawal (Kraken has no tx hash, Revolut X has one) with its fee leg in the same group.
    entry({ id: 'send', account: 'K', time: '2025-01-02T10:00:00Z', kind: 'withdrawal', asset: 'BTC', amount: '-0.6', group: 'g', txHash }),
    entry({ id: 'send:fee', account: 'K', time: '2025-01-02T10:00:00Z', kind: 'fee', asset: 'BTC', amount: '-0.0001', group: 'g' }),
  ];
  // The wallet's own view of the same move: 40 minutes later in the block, 0.0002 BTC network fee less.
  const arrived = (txHash?: string) => entry({ id: 'arrive', account: 'W', time: '2025-01-02T10:40:00Z', kind: 'deposit', asset: 'BTC', amount: '0.5998', txHash });
  const totals = (result: ReturnType<typeof run>) => ({
    invested: sum(result.flows.filter((flow) => flow.kind === 'deposit' || flow.kind === 'withdrawal').map((flow) => flow.value ?? 0)),
    realized: realizedPnl(result),
    value: sum(result.positions.filter((position) => position.day === '2025-01-04').map((position) => position.value ?? 0)),
  });

  it.each([
    ['by amount and time (no hash, as Kraken)', undefined, 'amount'],
    ['by tx hash (as Revolut X and the chain)', 'btc:h', 'hash'],
  ])('is linked %s, and invested, realized and value correct themselves', (_name, txHash, method) => {
    const before = run([bought, ...withdrawals(txHash)], { today: '2025-01-04', prices: PRICES });
    // Without the wallet the send leaves the tracked world: its gain is realized and net invested drops.
    expect(totals(before).invested).toBeCloseTo(10_000 - 0.6 * 15_000);
    expect(totals(before).realized).toBeCloseTo(0.6 * (15_000 - 10_000) + 0.0001 * (0 - 10_000));

    const after = run([bought, ...withdrawals(txHash), arrived(txHash)], { today: '2025-01-04', prices: PRICES });
    expect(after.meta.autoLinks).toEqual([{ outEntryId: 'send', inEntryIds: ['arrive'], method, leftover: '0.0002', leftoverAs: 'fee' }]);
    // Now it is a move between own accounts: invested is the purchase only, nothing realized but the fees (at cost),
    // and the wallet holds what arrived at the exchange's cost basis.
    expect(totals(after).invested).toBeCloseTo(10_000);
    expect(totals(after).realized).toBeCloseTo(-(0.0001 + 0.0002) * 10_000);
    expect(positionsOn(after, '2025-01-04')['W|BTC']).toEqual({ quantity: '0.5998', value: 0.5998 * 20_000, cost: expect.closeTo(0.5998 * 10_000) });
    expect(totals(after).value).toBeCloseTo((1 - 0.6 - 0.0001 + 0.5998) * 20_000);
    expect(after.flows.filter((flow) => flow.kind === 'withdrawal')).toEqual([]);
  });
});

describe('several withdrawals that paid one deposit together', () => {
  const pair = (txHash?: string) => [out('w1', 'A', '2025-01-02T10:00:00Z', '0.6', txHash), out('w2', 'A', '2025-01-02T10:00:00Z', '0.4', txHash)];
  const transit = `${TRANSIT_ACCOUNT_ID}|BTC`;

  it('are linked by a shared hash, each moving its own share and cost', () => {
    const { meta, flows, result } = match([...pair('btc:split'), incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:split')]);
    expect(meta.autoLinks).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1'], method: 'hash', leftover: '0', leftoverAs: 'none' },
      { outEntryId: 'w2', inEntryIds: ['r1'], method: 'hash', leftover: '0', leftoverAs: 'none' },
    ]);
    expect(meta.reviewCandidates).toEqual([]);
    expect(flows).toEqual([]);
    // Every account started with 5 BTC at 10'000: the moved 1 BTC keeps its cost of 10'000.
    expect(positionsOn(result, '2025-01-02')).toMatchObject({ 'A|BTC': { quantity: '4', cost: 40_000 }, 'W|BTC': { quantity: '6', cost: 60_000 } });
    expect(positionsOn(result, '2025-01-02')[transit]).toBeUndefined();
  });

  it('book a small leftover of the whole group once, as a network fee of the last withdrawal', () => {
    // 1 BTC sent, 0.997 arrived: 0.003 is within 0.5 % of the group (0.005), although more than 0.5 % of w2 (0.002).
    const { meta, flows, result } = match([...pair('btc:split'), incoming('r1', 'W', '2025-01-02T10:05:00Z', '0.997', 'btc:split')]);
    expect(meta.autoLinks).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1'], method: 'hash', leftover: '0', leftoverAs: 'none' },
      { outEntryId: 'w2', inEntryIds: ['r1'], method: 'hash', leftover: '0.003', leftoverAs: 'fee' },
    ]);
    expect(flows).toEqual([['w2', 'fee_network', '0.003']]);
    expect(positionsOn(result, '2025-01-02')).toMatchObject({ 'A|BTC': { quantity: '4' }, 'W|BTC': { quantity: '5.997' } });
  });

  it('link three withdrawals to one deposit', () => {
    const { meta, flows, result } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '0.5', 'btc:three'),
      out('w2', 'A', '2025-01-02T10:00:00Z', '0.3', 'btc:three'),
      out('w3', 'A', '2025-01-02T10:01:00Z', '0.2', 'btc:three'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:three'),
    ]);
    expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds, link.leftoverAs])).toEqual([
      ['w1', ['r1'], 'none'],
      ['w2', ['r1'], 'none'],
      ['w3', ['r1'], 'none'],
    ]);
    expect(flows).toEqual([]);
    expect(positionsOn(result, '2025-01-02')).toMatchObject({ 'A|BTC': { quantity: '4' }, 'W|BTC': { quantity: '6' } });
  });

  it('link only the withdrawal that paid the deposit when the other one went elsewhere', () => {
    // Same hash, but 0.4 + 0.1 is far more than the 0.4 that arrived: w1 alone paid it, w2 left the tracked world.
    const { meta, flows } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '0.4', 'btc:mix'),
      out('w2', 'A', '2025-01-02T10:00:00Z', '0.1', 'btc:mix'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '0.4', 'btc:mix'),
    ]);
    expect(meta.autoLinks).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1'], method: 'hash', leftover: '0', leftoverAs: 'none' }]);
    expect(meta.reviewCandidates).toEqual([]);
    expect(flows).toEqual([['w2', 'withdrawal', '0.1']]);
  });

  it('never link a deposit and offer it for review at once, whatever the order of the withdrawals', () => {
    // The small withdrawal sorts first and cannot take the deposit alone; the big one takes it, no question is left.
    for (const [small, big] of [['a', 'b'], ['b', 'a']]) {
      const { meta, flows } = match([
        out(small!, 'A', '2025-01-02T10:00:00Z', '2', 'btc:order'),
        out(big!, 'A', '2025-01-02T10:00:00Z', '8', 'btc:order'),
        incoming('r1', 'W', '2025-01-02T10:05:00Z', '8', 'btc:order'),
      ]);
      expect(meta.autoLinks.map((link) => link.outEntryId), small).toEqual([big]);
      expect(meta.reviewCandidates, small).toEqual([]);
      expect(flows, small).toEqual([[small, 'withdrawal', '2']]);
    }
  });

  it('ask about both answers when one withdrawal could have paid the deposit alone', () => {
    // 0.6 + 0.4 fit 1 BTC, but 1.2 could have paid it too (0.2 to someone else): no guess, both go to the review.
    const entries = [...pair('btc:guess'), out('w3', 'B', '2025-01-02T10:00:00Z', '1.2', 'btc:guess'), incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:guess')];
    const { meta } = match(entries);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1'], outEntryIds: ['w1', 'w2'] },
      { outEntryId: 'w3', inEntryIds: ['r1'] },
    ]);
    // Once the user rejected the single answer, the group is the only one left and is linked.
    const rejected = match(entries, [{ outEntryId: 'w3', inEntryId: 'r1', state: 'rejected' }]);
    expect(rejected.meta.autoLinks.map((link) => link.outEntryId)).toEqual(['w1', 'w2']);
    expect(rejected.meta.reviewCandidates).toEqual([]);
  });

  it('guess nothing when two groups fit, and link the one left once the user rejected a pair of the other', () => {
    const entries = [
      out('w1', 'A', '2025-01-02T10:00:00Z', '0.6', 'btc:two'),
      out('w2', 'A', '2025-01-02T10:00:00Z', '0.4', 'btc:two'),
      out('w3', 'A', '2025-01-02T10:00:00Z', '0.4', 'btc:two'),
      out('w4', 'B', '2025-01-02T10:00:00Z', '1.2', 'btc:two'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:two'),
    ];
    // w1 + w2 and w1 + w3 fit, and w4 alone could have paid it too: every withdrawal asks, nothing is linked.
    const { meta } = match(entries);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates.map((candidate) => [candidate.outEntryId, candidate.inEntryIds, candidate.outEntryIds])).toEqual([
      ['w1', ['r1'], undefined],
      ['w2', ['r1'], undefined],
      ['w3', ['r1'], undefined],
      ['w4', ['r1'], undefined],
    ]);
    // w3 and w4 rejected: w1 + w2 is the only answer left.
    const decided = match(entries, [
      { outEntryId: 'w3', inEntryId: 'r1', state: 'rejected' },
      { outEntryId: 'w4', inEntryId: 'r1', state: 'rejected' },
    ]);
    expect(decided.meta.autoLinks.map((link) => link.outEntryId)).toEqual(['w1', 'w2']);
    expect(decided.meta.reviewCandidates).toEqual([]);
  });

  it('let a deposit compete only when one account can reach it', () => {
    // r2 (1.5, in B) could only be paid by A (0.6 + 0.4) or C (0.5), and neither reaches it alone: it does not hide
    // A's group for r1. r1 has two answers (A's group, or B's 1 alone), so both are asked.
    const { meta } = match([
      ...pair('btc:reach'),
      out('w3', 'B', '2025-01-02T10:00:00Z', '1', 'btc:reach'),
      out('w4', 'K', '2025-01-02T10:00:00Z', '0.5', 'btc:reach'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:reach'),
      incoming('r2', 'B', '2025-01-02T10:05:00Z', '1.5', 'btc:reach'),
    ]);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1'], outEntryIds: ['w1', 'w2'] },
      { outEntryId: 'w3', inEntryIds: ['r1'] },
      // C's 0.5 with the same hash may be part of r2: a card that leads to the deposit.
      { outEntryId: 'w4', inEntryIds: ['r2'] },
    ]);
  });

  it('let a deposit compete only with the withdrawals whose account could have paid it', () => {
    // r2 (0.8): A's 0.6 + 0.4 leave 0.2, more than the tolerance, so A cannot have paid it; K's 0.8 did. A's group
    // pays r1, K's withdrawal pays r2, both linked.
    const { meta } = match([
      ...pair('btc:payer'),
      out('w3', 'K', '2025-01-02T10:00:00Z', '0.8', 'btc:payer'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:payer'),
      incoming('r2', 'V', '2025-01-02T10:05:00Z', '0.8', 'btc:payer'),
    ]);
    expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds])).toEqual([
      ['w1', ['r1']],
      ['w2', ['r1']],
      ['w3', ['r2']],
    ]);
    expect(meta.reviewCandidates).toEqual([]);
    // A 1 BTC withdrawal of K rejected for r2 could still have paid r1 alone: both answers for r1 are asked.
    const { meta: asked } = match(
      [
        ...pair('btc:payer'),
        out('w3', 'K', '2025-01-02T10:00:00Z', '1', 'btc:payer'),
        incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:payer'),
        incoming('r2', 'V', '2025-01-02T10:05:00Z', '0.8', 'btc:payer'),
      ],
      [{ outEntryId: 'w3', inEntryId: 'r2', state: 'rejected' }],
    );
    expect(asked.autoLinks).toEqual([]);
    expect(asked.reviewCandidates).toEqual([
      { outEntryId: 'w1', inEntryIds: ['r1'], outEntryIds: ['w1', 'w2'] },
      { outEntryId: 'w3', inEntryIds: ['r1'] },
    ]);
  });

  it('link nothing by guess when another account could have paid the deposit too, whatever the order of deposits', () => {
    // A could pay r1 (0.5 + 0.5) and r2 (0.45 + 0.45), K only r1 (0.6 + 0.4): r1 is a question, r2 is A's 0.45s.
    for (const [first, second] of [['10:05', '10:06'], ['10:06', '10:05']]) {
      const { meta } = match([
        out('a1', 'A', '2025-01-02T10:00:00Z', '0.5', 'btc:both'),
        out('a2', 'A', '2025-01-02T10:00:00Z', '0.5', 'btc:both'),
        out('a3', 'A', '2025-01-02T10:00:00Z', '0.45', 'btc:both'),
        out('a4', 'A', '2025-01-02T10:00:00Z', '0.45', 'btc:both'),
        out('k1', 'K', '2025-01-02T10:00:00Z', '0.6', 'btc:both'),
        out('k2', 'K', '2025-01-02T10:00:00Z', '0.4', 'btc:both'),
        incoming('r1', 'W', `2025-01-02T${first}:00Z`, '1', 'btc:both'),
        incoming('r2', 'V', `2025-01-02T${second}:00Z`, '0.9', 'btc:both'),
      ]);
      expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds]), first).toEqual([
        ['a3', ['r2']],
        ['a4', ['r2']],
      ]);
      expect(questions(meta), first).toEqual(['a1', 'a2', 'k1', 'k2'].map((id) => [id, ['r1']]));
    }
  });

  it('keep a larger deposit open for its group when a withdrawal asks about a smaller one, whatever the order', () => {
    // x (1) is A's 0.7 + 0.3 only; y (0.8) is B's 0.4 + 0.4 or K's 0.9 alone (asked). K's 0.9 never takes x.
    for (const [first, second] of [['10:05', '10:06'], ['10:06', '10:05']]) {
      const { meta } = match([
        out('a1', 'A', '2025-01-02T10:00:00Z', '0.7', 'btc:keep'),
        out('a2', 'A', '2025-01-02T10:00:00Z', '0.3', 'btc:keep'),
        out('b1', 'B', '2025-01-02T10:00:00Z', '0.4', 'btc:keep'),
        out('b2', 'B', '2025-01-02T10:00:00Z', '0.4', 'btc:keep'),
        out('c1', 'K', '2025-01-02T10:00:00Z', '0.9', 'btc:keep'),
        incoming('x', 'W', `2025-01-02T${first}:00Z`, '1', 'btc:keep'),
        incoming('y', 'V', `2025-01-02T${second}:00Z`, '0.8', 'btc:keep'),
      ]);
      expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds]), first).toEqual([
        ['a1', ['x']],
        ['a2', ['x']],
      ]);
      expect(meta.reviewCandidates, first).toEqual([
        { outEntryId: 'b1', inEntryIds: ['y'], outEntryIds: ['b1', 'b2'] },
        { outEntryId: 'c1', inEntryIds: ['y'] },
      ]);
    }
  });

  it('ask every withdrawal that could have paid a deposit when two accounts could, and link nothing beside it', () => {
    // r1 (1) is A's 0.55 + 0.45 or B's 0.6 + 0.4; r2 (0.6) may be B's 0.6, or from outside if B paid r1.
    const { meta } = match([
      out('a1', 'A', '2025-01-02T10:00:00Z', '0.55', 'btc:open'),
      out('a2', 'A', '2025-01-02T10:00:00Z', '0.45', 'btc:open'),
      out('b1', 'B', '2025-01-02T10:00:00Z', '0.6', 'btc:open'),
      out('b2', 'B', '2025-01-02T10:00:00Z', '0.4', 'btc:open'),
      incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:open'),
      incoming('r2', 'V', '2025-01-02T10:05:00Z', '0.6', 'btc:open'),
    ]);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates.find((candidate) => candidate.outEntryId === 'b1')).toEqual({ outEntryId: 'b1', inEntryIds: ['r1', 'r2'] });
  });

  describe('an open question pulls in every possible payer of its deposits', () => {
    const at = (id: string, account: string, amount: string) => out(id, account, '2025-01-02T10:00:00Z', amount, 'btc:pull');
    const into = (id: string, account: string, amount: string) => incoming(id, account, '2025-01-02T10:05:00Z', amount, 'btc:pull');
    const askedAbout = (meta: ReturnType<typeof match>['meta'], id: string) => meta.reviewCandidates.find((candidate) => candidate.outEntryId === id)?.inEntryIds;

    it('asks the other payers of a deposit that a member of an open set could have paid in a group', () => {
      // r1: A's or B's set. L (0.9): K's 0.9 alone or B's 0.6 + 0.3. Nothing is linked, K and B's 0.3 ask about L.
      const { meta } = match([at('a1', 'A', '0.55'), at('a2', 'A', '0.45'), at('b1', 'B', '0.6'), at('b2', 'B', '0.4'), at('b3', 'B', '0.3'), at('k1', 'K', '0.9'), into('r1', 'W', '1'), into('L', 'V', '0.9')]);
      expect(meta.autoLinks).toEqual([]);
      expect(askedAbout(meta, 'k1')).toEqual(['L']);
      expect(askedAbout(meta, 'b3')).toEqual(['L']);
      expect(askedAbout(meta, 'b1')).toEqual(['L', 'r1']);
    });

    it('asks a withdrawal that matches a deposit taken by another question', () => {
      // r2 (0.6) is in B's 0.6 question; C's 0.6 could have paid it too and asks, alone or as 0.3 + 0.3.
      const { meta } = match([at('a1', 'A', '0.55'), at('a2', 'A', '0.45'), at('b1', 'B', '0.6'), at('b2', 'B', '0.4'), at('c1', 'K', '0.6'), into('r1', 'W', '1'), into('r2', 'V', '0.6')]);
      expect(meta.autoLinks).toEqual([]);
      expect(askedAbout(meta, 'c1')).toEqual(['r2']);
      const split = match([at('a1', 'A', '0.55'), at('a2', 'A', '0.45'), at('b1', 'B', '0.6'), at('b2', 'B', '0.4'), at('c1', 'K', '0.3'), at('c2', 'K', '0.3'), into('r1', 'W', '1'), into('r2', 'V', '0.6')]);
      expect(split.meta.autoLinks).toEqual([]);
      expect(askedAbout(split.meta, 'c1')).toEqual(['r2']);
      expect(askedAbout(split.meta, 'c2')).toEqual(['r2']);
    });

    it('asks the other payers of a deposit that a withdrawal asked alone could have paid', () => {
      // r1: A's set or K's 1 alone; K's 1 could also have paid r2, which C's 0.6 matches: C asks too.
      const { meta } = match([at('a1', 'A', '0.55'), at('a2', 'A', '0.45'), at('k1', 'K', '1'), at('c1', 'B', '0.6'), into('r1', 'W', '1'), into('r2', 'V', '0.6')]);
      expect(meta.autoLinks).toEqual([]);
      expect(meta.reviewCandidates).toContainEqual({ outEntryId: 'a1', inEntryIds: ['r1'], outEntryIds: ['a1', 'a2'] });
      expect(askedAbout(meta, 'k1')).toEqual(['r1', 'r2']);
      expect(askedAbout(meta, 'c1')).toEqual(['r2']);
    });

    it('holds a deposit whose fitting sets all have a rejected pair, and asks what is left', () => {
      // A Revolut X batch: 0.006 + 0.004 went to the wallet, another 0.004 and 0.012 elsewhere; the user once rejected
      // 0.006 for the deposit. Two sets with that rejected pair fit: the 0.012 must not be linked by itself.
      const { meta } = match([at('p6', 'A', '0.006'), at('p4', 'A', '0.004'), at('q4', 'A', '0.004'), at('p12', 'A', '0.012'), into('d10', 'W', '0.010')], [
        { outEntryId: 'p6', inEntryId: 'd10', state: 'rejected' },
      ]);
      expect(meta.autoLinks).toEqual([]);
      expect(askedAbout(meta, 'p12')).toEqual(['d10']);
      expect(askedAbout(meta, 'p4')).toEqual(['d10']);
      expect(askedAbout(meta, 'q4')).toEqual(['d10']);
    });

    it('counts only accounts that could pay a deposit when another account has too many candidates to tell', () => {
      // Da (1) is A's 0.6 + 0.4; Db (0.7) only X's 13 times 0.06 could have paid (too many to tell which). A is never
      // asked about Db, and X's legs together (0.78) cannot reach Da.
      const many = Array.from({ length: 13 }, (_, index) => at(`x${String(index).padStart(2, '0')}`, 'B', '0.06'));
      for (const [first, second] of [['10:05', '10:06'], ['10:06', '10:05']]) {
        const { meta } = match([
          at('a1', 'A', '0.6'),
          at('a2', 'A', '0.4'),
          ...many,
          incoming('Da', 'W', `2025-01-02T${first}:00Z`, '1', 'btc:pull'),
          incoming('Db', 'V', `2025-01-02T${second}:00Z`, '0.7', 'btc:pull'),
        ]);
        expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds]), first).toEqual([
          ['a1', ['Da']],
          ['a2', ['Da']],
        ]);
        expect(questions(meta), first).toEqual(many.map((item) => [item.id, ['Db']]));
      }
    });

    it('ends and asks when too many withdrawals fit a deposit that has a rejected pair', () => {
      // 13 legs of 0.003 for a 0.010 deposit, one rejected: the search gives up; the 12 others ask, nothing hangs.
      const legs = Array.from({ length: 13 }, (_, index) => at(`x${String(index).padStart(2, '0')}`, 'A', '0.003'));
      const { meta } = match([...legs, into('d10', 'W', '0.010')], [{ outEntryId: 'x00', inEntryId: 'd10', state: 'rejected' }]);
      expect(meta.autoLinks).toEqual([]);
      expect(meta.reviewCandidates.map((candidate) => candidate.outEntryId)).toEqual(legs.slice(1).map((leg) => leg.id));
    });

    it('lets only the actual payers of another deposit drop out of a group, whatever the order of the deposits', () => {
      // One OneKey EVM transaction: 0.006 + 0.004 paid d10, 0.008 paid d8, another 0.010 went elsewhere. The user
      // rejected 0.006 for d10 and the 0.010 for d8. d10 is a question (the set with the rejected pair, or the 0.010
      // alone), never the 0.010 by itself; d8 is the 0.008.
      for (const [first, second] of [['10:05', '10:06'], ['10:06', '10:05']]) {
        const { meta } = match(
          [
            at('p6', 'A', '0.006'),
            at('p4', 'A', '0.004'),
            at('p8', 'A', '0.008'),
            at('p10', 'A', '0.010'),
            incoming('d10', 'W', `2025-01-02T${first}:00Z`, '0.010', 'btc:pull'),
            incoming('d8', 'V', `2025-01-02T${second}:00Z`, '0.008', 'btc:pull'),
          ],
          [
            { outEntryId: 'p6', inEntryId: 'd10', state: 'rejected' },
            { outEntryId: 'p10', inEntryId: 'd8', state: 'rejected' },
          ],
        );
        expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds]), first).toEqual([['p8', ['d8']]]);
        expect(askedAbout(meta, 'p10'), first).toEqual(['d10']);
      }
    });

    it('links no single withdrawal where a set with a rejected pair could still have paid the deposit', () => {
      // 0.006 + 0.004 paid d10, the other 0.010 went elsewhere; the user rejected 0.006 for d10 and the 0.010 for d4.
      // The 0.004 may also be d4's payer, so d10 is no group question in step 2a, but the 0.010 is still not linked alone.
      for (const [first, second] of [['10:05', '10:06'], ['10:06', '10:05']]) {
        const { meta } = match(
          [
            at('p6', 'A', '0.006'),
            at('p4', 'A', '0.004'),
            at('p10', 'A', '0.010'),
            incoming('d10', 'W', `2025-01-02T${first}:00Z`, '0.010', 'btc:pull'),
            incoming('d4', 'V', `2025-01-02T${second}:00Z`, '0.004', 'btc:pull'),
          ],
          [
            { outEntryId: 'p6', inEntryId: 'd10', state: 'rejected' },
            { outEntryId: 'p10', inEntryId: 'd4', state: 'rejected' },
          ],
        );
        expect(meta.autoLinks.some((link) => link.outEntryId === 'p10'), first).toBe(false);
        expect(askedAbout(meta, 'p10'), first).toEqual(['d10']);
      }
    });

    it('finds sets of five and more withdrawals', () => {
      const legs = Array.from({ length: 5 }, (_, index) => at(`l${index}`, 'A', '0.002'));
      // Five legs of 0.002 alone: linked as one group.
      expect(match([...legs, into('d10', 'W', '0.010')]).meta.autoLinks.map((link) => link.outEntryId)).toEqual(['l0', 'l1', 'l2', 'l3', 'l4']);
      // Plus an unrelated 0.010 and 0.009: the 0.010 could have paid it alone, so both answers are asked.
      const single = match([...legs, at('p9', 'A', '0.009'), at('p10', 'A', '0.010'), into('d10', 'W', '0.010')]).meta;
      expect(single.autoLinks).toEqual([]);
      expect(askedAbout(single, 'p10')).toEqual(['d10']);
      // Plus an unrelated 0.007 and 0.003, a second set: nothing is linked.
      const sets = match([...legs, at('p7', 'A', '0.007'), at('p3', 'A', '0.003'), into('d10', 'W', '0.010')]).meta;
      expect(sets.autoLinks).toEqual([]);
      // Every leg rejected: the single 0.010 is the only answer left and is linked.
      const rejected = legs.map((leg): TransferLink => ({ outEntryId: leg.id, inEntryId: 'd10', state: 'rejected' }));
      expect(match([...legs, at('p10', 'A', '0.010'), into('d10', 'W', '0.010')], rejected).meta.autoLinks.map((link) => link.outEntryId)).toEqual(['p10']);
    });

    it('links a single withdrawal when no set of any size fits', () => {
      // 0.3 + 4 x 0.2 leave 0.1 over even all together: the 1.0 paid it.
      const { meta } = match([at('s3', 'A', '0.3'), at('s2a', 'A', '0.2'), at('s2b', 'A', '0.2'), at('s2c', 'A', '0.2'), at('s2d', 'A', '0.2'), at('p', 'A', '1.0'), into('d', 'W', '1.0')]);
      expect(meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds])).toEqual([['p', ['d']]]);
      expect(meta.reviewCandidates).toEqual([]);
    });

    it('keeps sets with a rejected pair in view when an account has too many candidates to search', () => {
      // 0.003 + 0.005 fit d8, 0.003 + 0.009 fit d12 (0.009 rejected for both); ten tiny legs make 13 candidates for
      // d12, so it can't be searched: d8's group is not linked, as with nine tiny legs (searched).
      for (const count of [9, 10]) {
        const tiny = Array.from({ length: count }, (_, index) => at(`t${index}`, 'A', '0.0001'));
        const { meta } = match(
          [at('p3', 'A', '0.003'), at('p5', 'A', '0.005'), at('p9', 'A', '0.009'), ...tiny, into('d8', 'V', '0.008'), into('d12', 'W', '0.012')],
          [
            { outEntryId: 'p9', inEntryId: 'd8', state: 'rejected' },
            { outEntryId: 'p9', inEntryId: 'd12', state: 'rejected' },
          ],
        );
        expect(meta.autoLinks, String(count)).toEqual([]);
      }
    });

    it('holds back a group whose member may belong to a set with a rejected pair for another deposit', () => {
      // 0.003 + 0.005 fit d8, 0.003 + 0.007 fit d10 (0.007 rejected for d10), the 0.010 was rejected for d8: the
      // 0.003 may be d10's, so neither d8's group nor the 0.010 alone is linked.
      const { meta } = match(
        [at('p3', 'A', '0.003'), at('p5', 'A', '0.005'), at('p7', 'A', '0.007'), at('p10', 'A', '0.010'), into('d8', 'V', '0.008'), into('d10', 'W', '0.010')],
        [
          { outEntryId: 'p7', inEntryId: 'd10', state: 'rejected' },
          { outEntryId: 'p10', inEntryId: 'd8', state: 'rejected' },
        ],
      );
      expect(meta.autoLinks).toEqual([]);
      expect(askedAbout(meta, 'p10')).toEqual(['d10']);
    });

    it('counts withdrawals held for another question as possible payers before linking one alone', () => {
      // 0.006 + 0.004 paid d10, 0.002 + 0.002 paid d4, another 0.010 went elsewhere; the user rejected 0.006 for d10 and
      // the 0.010 for d4. The 0.004 is held for d4's question, but may be d10's answer: the 0.010 is asked, not linked.
      for (const [first, second] of [['10:05', '10:06'], ['10:06', '10:05']]) {
        const { meta } = match(
          [
            at('p6', 'A', '0.006'),
            at('p4', 'A', '0.004'),
            at('q2', 'A', '0.002'),
            at('r2', 'A', '0.002'),
            at('p10', 'A', '0.010'),
            incoming('d10', 'W', `2025-01-02T${first}:00Z`, '0.010', 'btc:pull'),
            incoming('d4', 'V', `2025-01-02T${second}:00Z`, '0.004', 'btc:pull'),
          ],
          [
            { outEntryId: 'p6', inEntryId: 'd10', state: 'rejected' },
            { outEntryId: 'p10', inEntryId: 'd4', state: 'rejected' },
          ],
        );
        expect(meta.autoLinks, first).toEqual([]);
        expect(askedAbout(meta, 'p10'), first).toEqual(['d10']);
      }
    });

    it('links no single withdrawal while a set with one of the held withdrawals could still have paid the deposit', () => {
      // One Revolut X batch into one wallet: d8 (0.8) is 0.35 + 0.45 or 0.5 + 0.3, d11 (1.1) is 0.5 + 0.6 or 1.1 alone.
      const links: TransferLink[] = [
        { outEntryId: 'p35', inEntryId: 'd11', state: 'rejected' },
        { outEntryId: 'p45', inEntryId: 'd11', state: 'rejected' },
        { outEntryId: 'p110', inEntryId: 'd8', state: 'rejected' },
      ];
      const { meta } = match([at('p35', 'A', '0.35'), at('p45', 'A', '0.45'), at('p50', 'A', '0.5'), at('p30', 'A', '0.3'), at('p60', 'A', '0.6'), at('p110', 'A', '1.1'), into('d8', 'W', '0.8'), into('d11', 'W', '1.1')], links);
      expect(meta.autoLinks).toEqual([]);
      expect(askedAbout(meta, 'p110')).toEqual(['d11']);
    });
  });

  it('link no single withdrawal where a group could have paid the deposit just as well', () => {
    // The user said K's 1 did not pay r2 (0.6). r1 (1) could be K's 1 alone or A's 0.6 + 0.4: asked, not guessed.
    const { meta } = match(
      [
        ...pair('btc:single'),
        out('w3', 'K', '2025-01-02T10:00:00Z', '1', 'btc:single'),
        incoming('r1', 'W', '2025-01-02T10:05:00Z', '1', 'btc:single'),
        incoming('r2', 'V', '2025-01-02T10:05:00Z', '0.6', 'btc:single'),
      ],
      [{ outEntryId: 'w3', inEntryId: 'r2', state: 'rejected' }],
    );
    expect(meta.autoLinks.some((link) => link.outEntryId === 'w3')).toBe(false);
    expect(meta.reviewCandidates.some((candidate) => candidate.outEntryId === 'w3' && candidate.inEntryIds.includes('r1'))).toBe(true);
  });

  it('form no group with a withdrawal that is not needed, even when a reported fee widens the tolerance', () => {
    // 0.6 + 0.403 cover 1 BTC (0.003 fee); w3 (0.01, with a 0.02 fee leg) fits the tolerance too but adds nothing.
    const { meta } = match([
      out('w1', 'A', '2025-01-02T10:00:00Z', '0.6'),
      out('w2', 'A', '2025-01-02T10:00:00Z', '0.403'),
      entry({ id: 'w3', account: 'A', time: '2025-01-02T10:00:00Z', kind: 'withdrawal', asset: 'BTC', amount: '-0.01', group: 'g3' }),
      entry({ id: 'w3:fee', account: 'A', time: '2025-01-02T10:00:00Z', kind: 'fee', asset: 'BTC', amount: '-0.02', group: 'g3' }),
      incoming('r1', 'W', '2025-01-02T11:00:00Z', '1'),
    ]);
    expect(meta.reviewCandidates).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1'], outEntryIds: ['w1', 'w2'] }]);
  });

  it('link a deposit that the chain dated a minute before the withdrawals, without an empty transit', () => {
    const { meta, flows, result } = match([...pair('btc:early'), incoming('r1', 'W', '2025-01-02T09:59:00Z', '1', 'btc:early')]);
    expect(meta.autoLinks.map((link) => link.outEntryId)).toEqual(['w1', 'w2']);
    expect(flows).toEqual([]);
    expect(positionsOn(result, '2025-01-02')).toMatchObject({ 'A|BTC': { quantity: '4' }, 'W|BTC': { quantity: '6' } });
    expect(positionsOn(result, '2025-01-02')[transit]).toBeUndefined();
  });

  describe('two Revolut X withdrawals, one wallet deposit a minute earlier, one pair rejected', () => {
    const entries = [
      out('w1', 'A', '2025-01-02T10:00:00Z', '0.00612345', 'btc:split'),
      out('w2', 'A', '2025-01-02T10:00:00Z', '0.0005', 'btc:split'),
      incoming('r1', 'W', '2025-01-02T09:59:00Z', '0.00662345', 'btc:split'),
    ];
    const rejectedW2: TransferLink = { outEntryId: 'w2', inEntryId: 'r1', state: 'rejected' };

    it('asks about the whole group instead of the single pair that cannot be confirmed', () => {
      const { meta, flows } = match(entries, [rejectedW2]);
      expect(meta.autoLinks).toEqual([]);
      expect(meta.reviewCandidates).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1'], outEntryIds: ['w1', 'w2'] }]);
      // Until the user decides, all three count as external flows.
      expect(flows.map(([id]) => id)).toEqual(['r1', 'w1', 'w2']);
    });

    it('moves the whole deposit once the user confirms the group (both pairs confirmed)', () => {
      const { meta, flows, result } = match(entries, [
        { outEntryId: 'w1', inEntryId: 'r1', state: 'confirmed' },
        { outEntryId: 'w2', inEntryId: 'r1', state: 'confirmed' },
      ]);
      expect(meta.reviewCandidates).toEqual([]);
      expect(flows).toEqual([]);
      expect(positionsOn(result, '2025-01-02')).toMatchObject({ 'A|BTC': { quantity: '4.99337655' }, 'W|BTC': { quantity: '5.00662345' } });
    });

    it('keeps them apart when the user rejects every pair', () => {
      const { meta, flows } = match(entries, [rejectedW2, { outEntryId: 'w1', inEntryId: 'r1', state: 'rejected' }]);
      expect(meta.reviewCandidates).toEqual([]);
      expect(flows.map(([id]) => id)).toEqual(['r1', 'w1', 'w2']);
    });
  });

  it('go to the review list without a hash, by amount and time', () => {
    const { meta, flows } = match([...pair(), incoming('r1', 'W', '2025-01-02T11:00:00Z', '1')]);
    expect(meta.autoLinks).toEqual([]);
    expect(meta.reviewCandidates).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1'], outEntryIds: ['w1', 'w2'] }]);
    expect(flows.map(([id]) => id)).toEqual(['w1', 'w2', 'r1']);
    // More than 48 h later, or two possible sets: no question.
    expect(match([...pair(), incoming('r1', 'W', '2025-01-04T11:00:00Z', '1')]).meta.reviewCandidates).toEqual([]);
    expect(match([...pair(), out('w3', 'A', '2025-01-02T10:00:00Z', '0.6'), incoming('r1', 'W', '2025-01-02T11:00:00Z', '1')]).meta.reviewCandidates).toEqual([]);
  });

  it('ask about an amount group although another account has many small withdrawals that fit no set', () => {
    // No hashes: A's 0.6 + 0.4 fit 1 BTC; B's five 0.21 come to 1.05, too much for any set.
    const small = Array.from({ length: 5 }, (_, index) => out(`b${index}`, 'B', '2025-01-02T10:00:00Z', '0.21'));
    const { meta } = match([...pair(), ...small, incoming('r1', 'W', '2025-01-02T11:00:00Z', '1')]);
    expect(meta.reviewCandidates).toEqual([{ outEntryId: 'w1', inEntryIds: ['r1'], outEntryIds: ['w1', 'w2'] }]);
  });

  it('book a confirmed group whose deposit is larger than what was sent with the extra as a deposit', () => {
    const confirmed: TransferLink[] = [
      { outEntryId: 'w1', inEntryId: 'r1', state: 'confirmed' },
      { outEntryId: 'w2', inEntryId: 'r1', state: 'confirmed' },
    ];
    const { flows } = match([...pair('btc:a'), incoming('r1', 'W', '2025-01-02T11:00:00Z', '1.2', 'btc:b')], confirmed);
    expect(flows).toEqual([['r1', 'deposit', '0.2']]);
  });
});
