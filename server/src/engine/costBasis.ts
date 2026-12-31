// Moving average cost per asset, pooled across all accounts (DESIGN.md 2.5).
// Quantities are exact decimals per account; cost is one number per asset pool.
// The whole engine changes holdings only through acquire(), dispose() and move().
import Big from 'big.js';

const ZERO = new Big(0);

interface Pool {
  quantity: Big;
  cost: number;
  /** Average cost of one unit, once asked for; dropped when the pool changes. */
  average?: number;
}

interface Disposal {
  /** Cost taken out of the pool (average cost x the quantity the account really held). */
  cost: number;
  /** Quantity beyond the account's holdings (0 when the account held enough). */
  excess: Big;
}

export class Ledger {
  private readonly pools = new Map<string, Pool>();
  /** account id -> asset id -> quantity (negative only where the account may be overdrawn). */
  private readonly holdings = new Map<string, Map<string, Big>>();
  /** Assets with a changed holding or cost since the caller last cleared it. */
  readonly touched = new Set<string>();
  /** Goes up when an account starts or stops holding an asset. */
  held = 0;

  /**
   * `overdraft`: accounts that may hold less than nothing of these assets (money at a bank: the order of a day's bookings
   * is not known, and a card payment is dated before the bank takes it). Then the pool may be negative too: its cost is
   * what the missing part was worth.
   */
  constructor(private readonly overdraft: { accounts: ReadonlySet<string>; assets: ReadonlySet<string> } = { accounts: new Set(), assets: new Set() }) {}

  /** A ledger with the same content that changes on its own. */
  copy(): Ledger {
    const copy = new Ledger(this.overdraft);
    for (const [assetId, pool] of this.pools) copy.pools.set(assetId, { ...pool });
    for (const [accountId, assets] of this.holdings) copy.holdings.set(accountId, new Map(assets));
    return copy;
  }

  quantity(accountId: string, assetId: string): Big {
    return this.holdings.get(accountId)?.get(assetId) ?? ZERO;
  }

  poolQuantity(assetId: string): Big {
    return this.pools.get(assetId)?.quantity ?? ZERO;
  }

  poolCost(assetId: string): number {
    return this.pools.get(assetId)?.cost ?? 0;
  }

  /** Average cost of one unit; 0 for an empty pool. */
  averageCost(assetId: string): number {
    const pool = this.pools.get(assetId);
    if (!pool) return 0;
    return (pool.average ??= pool.quantity.eq(0) ? 0 : pool.cost / Number(pool.quantity));
  }

  /** Cost dispose() would take for this quantity right now, without changing anything. */
  costOf(accountId: string, assetId: string, quantity: Big): number {
    return this.costFor(assetId, this.heldPart(accountId, assetId, quantity));
  }

  acquire(accountId: string, assetId: string, quantity: Big, cost: number): void {
    const pool = this.pool(assetId);
    pool.quantity = pool.quantity.plus(quantity);
    // An emptied pool (a debt paid back) keeps no rounding residue.
    pool.cost = pool.quantity.eq(0) ? 0 : pool.cost + cost;
    pool.average = undefined;
    this.setQuantity(accountId, assetId, this.quantity(accountId, assetId).plus(quantity));
  }

  /**
   * Takes `quantity` out of the account and the pool at average cost. Only what the account holds (or may overdraw) leaves the pool;
   * the rest is the excess (cost 0, reported as oversold by the caller). `unitValue`: what a unit is worth now, the cost of
   * what an overdraft takes beyond the pool.
   */
  dispose(accountId: string, assetId: string, quantity: Big, unitValue = 0): Disposal {
    const held = this.heldPart(accountId, assetId, quantity);
    const pool = this.poolQuantity(assetId);
    const there = pool.gt(0) ? pool : ZERO;
    const missing = held.gt(there) ? held.minus(there) : ZERO;
    const cost = this.costFor(assetId, held.minus(missing)) + unitValue * Number(missing);
    if (held.gt(0)) {
      const pool = this.pool(assetId);
      pool.quantity = pool.quantity.minus(held);
      // An emptied pool keeps no rounding residue.
      pool.cost = pool.quantity.eq(0) ? 0 : pool.cost - cost;
      pool.average = undefined;
      this.setQuantity(accountId, assetId, this.quantity(accountId, assetId).minus(held));
    }
    return { cost, excess: quantity.minus(held) };
  }

  /** Moves quantity between two accounts; the pool (and so the cost) stays unchanged. Returns the excess. */
  move(fromAccountId: string, toAccountId: string, assetId: string, quantity: Big): Big {
    const held = this.heldPart(fromAccountId, assetId, quantity);
    this.setQuantity(fromAccountId, assetId, this.quantity(fromAccountId, assetId).minus(held));
    this.setQuantity(toAccountId, assetId, this.quantity(toAccountId, assetId).plus(held));
    return quantity.minus(held);
  }

  /** Every (account, asset) with a non-zero quantity. */
  *positions(): Generator<{ accountId: string; assetId: string; quantity: Big }> {
    for (const [accountId, assets] of this.holdings) {
      for (const [assetId, quantity] of assets) yield { accountId, assetId, quantity };
    }
  }

  private heldPart(accountId: string, assetId: string, quantity: Big): Big {
    if (this.overdraft.accounts.has(accountId) && this.overdraft.assets.has(assetId)) return quantity;
    const held = this.quantity(accountId, assetId);
    return quantity.gt(held) ? held : quantity;
  }

  private costFor(assetId: string, quantity: Big): number {
    if (quantity.lte(0)) return 0;
    const pool = this.pools.get(assetId);
    if (!pool) return 0;
    // The whole pool leaves: take its exact cost, no rounding residue.
    if (quantity.eq(pool.quantity)) return pool.cost;
    return this.averageCost(assetId) * Number(quantity);
  }

  private pool(assetId: string): Pool {
    let pool = this.pools.get(assetId);
    if (!pool) {
      pool = { quantity: ZERO, cost: 0 };
      this.pools.set(assetId, pool);
    }
    return pool;
  }

  private setQuantity(accountId: string, assetId: string, quantity: Big): void {
    this.touched.add(assetId);
    let assets = this.holdings.get(accountId);
    if (!assets) {
      assets = new Map();
      this.holdings.set(accountId, assets);
    }
    const before = assets.size;
    if (quantity.eq(0)) assets.delete(assetId);
    else assets.set(assetId, quantity);
    if (assets.size !== before) this.held++;
  }
}
