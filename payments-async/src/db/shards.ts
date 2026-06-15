/**
 * The shard store payment rows spread across N shard DBs ("chunkservers").
 * Writes are routed by the sharding function; reads that need a whole request
 * fan out to every shard and merge (scatter-gather), because one request's
 * payments are deliberately distributed across all shards.
 */

import type pg from 'pg';
import { newId } from '../ids.ts';
import type { PaymentRow, PaymentStatus } from '../types.ts';
import { groupByShard, shardIndexFor } from './sharding.ts';

/** A payment ready to be persisted (idempotency key already resolved). */
export interface PreparedPayment {
  requestId: string;
  idempotencyKey: string;
  storeId: string;
  coffeeType: string;
  price: string;
  currency: string;
  loyaltyCardId: string;
}

interface PaymentDbRow {
  id: string;
  request_id: string;
  idempotency_key: string;
  store_id: string;
  coffee_type: string;
  price: string;
  currency: string;
  loyalty_card_id: string;
  status: PaymentStatus;
  attempts: number;
  remote_payment_id: string | null;
  last_error: string | null;
}

function toPaymentRow(r: PaymentDbRow): PaymentRow {
  return {
    id: r.id,
    requestId: r.request_id,
    idempotencyKey: r.idempotency_key,
    storeId: r.store_id,
    coffeeType: r.coffee_type,
    price: r.price,
    currency: r.currency.trim(),
    loyaltyCardId: r.loyalty_card_id,
    status: r.status,
    attempts: r.attempts,
    remotePaymentId: r.remote_payment_id,
    lastError: r.last_error,
  };
}

const RETURNING = `id, request_id, idempotency_key, store_id, coffee_type, price,
                   currency, loyalty_card_id, status, attempts, remote_payment_id, last_error`;

export class ShardStore {
  readonly #shards: pg.Pool[];

  constructor(shards: pg.Pool[]) {
    this.#shards = shards;
  }

  get shardCount(): number {
    return this.#shards.length;
  }

  /**
   * Inserts all payments of a request, each into its owning shard. Idempotent:
   * a duplicate idempotency_key (same logical payment, same shard) is ignored.
   * Returns the number of rows actually inserted (new, non-duplicate).
   */
  async insertPayments(payments: PreparedPayment[]): Promise<number> {
    const buckets = groupByShard(payments, this.shardCount, (p) => p.idempotencyKey);
    const inserted = await Promise.all(
      buckets.map((bucket, shardIndex) => this.#insertBatch(shardIndex, bucket)),
    );
    return inserted.reduce((a, b) => a + b, 0);
  }

  async #insertBatch(shardIndex: number, payments: PreparedPayment[]): Promise<number> {
    if (payments.length === 0) return 0;
    const cols = 8;
    const values: unknown[] = [];
    const tuples = payments.map((p, i) => {
      const base = i * cols;
      values.push(
        newId(),
        p.requestId,
        p.idempotencyKey,
        p.storeId,
        p.coffeeType,
        p.price,
        p.currency,
        p.loyaltyCardId,
      );
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`;
    });
    const { rowCount } = await this.#shards[shardIndex].query(
      `INSERT INTO payments
         (id, request_id, idempotency_key, store_id, coffee_type, price, currency, loyalty_card_id)
       VALUES ${tuples.join(', ')}
       ON CONFLICT (idempotency_key) DO NOTHING`,
      values,
    );
    return rowCount ?? 0;
  }

  /**
   * Atomically claims up to `batch` PENDING payments on one shard, flipping them
   * to PROCESSING so a concurrent worker (or another app instance) won't grab
   * the same rows FOR UPDATE SKIP LOCKED makes the claim contention-free.
   */
  async claimPending(shardIndex: number, batch: number): Promise<PaymentRow[]> {
    const { rows } = await this.#shards[shardIndex].query<PaymentDbRow>(
      `UPDATE payments SET status = 'PROCESSING', attempts = attempts + 1, updated_at = now()
       WHERE id IN (
         SELECT id FROM payments
         WHERE status = 'PENDING'
         ORDER BY created_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING ${RETURNING}`,
      [batch],
    );
    return rows.map(toPaymentRow);
  }

  async markDone(shardIndex: number, id: string, remotePaymentId: string): Promise<void> {
    await this.#shards[shardIndex].query(
      `UPDATE payments SET status = 'DONE', remote_payment_id = $2, last_error = NULL, updated_at = now()
       WHERE id = $1`,
      [id, remotePaymentId],
    );
  }

  async markFailed(shardIndex: number, id: string, error: string): Promise<void> {
    await this.#shards[shardIndex].query(
      `UPDATE payments SET status = 'FAILED', last_error = $2, updated_at = now() WHERE id = $1`,
      [id, error.slice(0, 500)],
    );
  }

  /**
   * Resets PROCESSING rows older than staleMs back to PENDING recovery after
   * a worker crash mid-batch (GFS "fast recovery": no special-case shutdown,
   * just reclaim and retry). Returns total reclaimed across shards.
   */
  async reclaimStale(staleMs: number): Promise<number> {
    const counts = await Promise.all(
      this.#shards.map(async (shard) => {
        const { rowCount } = await shard.query(
          `UPDATE payments SET status = 'PENDING', updated_at = now()
           WHERE status = 'PROCESSING' AND updated_at < now() - ($1::bigint * interval '1 millisecond')`,
          [staleMs],
        );
        return rowCount ?? 0;
      }),
    );
    return counts.reduce((a, b) => a + b, 0);
  }

  /** Scatter-gather: per-status counts for one request, summed across shards. */
  async statusCounts(requestId: string): Promise<Record<PaymentStatus, number>> {
    const totals: Record<PaymentStatus, number> = {
      PENDING: 0,
      PROCESSING: 0,
      DONE: 0,
      FAILED: 0,
    };
    const perShard = await Promise.all(
      this.#shards.map((shard) =>
        shard.query<{ status: PaymentStatus; count: string }>(
          `SELECT status, count(*) AS count FROM payments WHERE request_id = $1 GROUP BY status`,
          [requestId],
        ),
      ),
    );
    for (const result of perShard) {
      for (const row of result.rows) totals[row.status] += Number(row.count);
    }
    return totals;
  }

  /** Scatter-gather: all payment rows of a request, merged across shards. */
  async listPayments(requestId: string): Promise<PaymentRow[]> {
    const perShard = await Promise.all(
      this.#shards.map((shard) =>
        shard.query<PaymentDbRow>(
          `SELECT ${RETURNING} FROM payments WHERE request_id = $1`,
          [requestId],
        ),
      ),
    );
    return perShard.flatMap((r) => r.rows.map(toPaymentRow));
  }

  /** Exposes the routing decision for diagnostics (e.g. /healthz, tests). */
  shardOf(idempotencyKey: string): number {
    return shardIndexFor(idempotencyKey, this.shardCount);
  }
}
