/**
 * Application service the use cases, independent of HTTP. Ties together
 * validation, the coordinator (request metadata) and the shards (payment rows).
 */

import type { CoordinatorStore } from './db/coordinator.ts';
import type { PreparedPayment, ShardStore } from './db/shards.ts';
import { deriveIdempotencyKey, newId } from './ids.ts';
import { deriveRequestStatus } from './status.ts';
import type { PaymentRow, RequestStatusView } from './types.ts';
import { validatePayment } from './validate.ts';

export interface SubmitResult {
  requestId: string;
  accepted: number; // distinct, newly-stored payments
  rejected: { index: number; errors: string[] }[];
}

export interface StatusResult extends RequestStatusView {
  payments?: PaymentRow[];
}

export class PaymentsService {
  readonly #shards: ShardStore;
  readonly #coordinator: CoordinatorStore;

  constructor(shards: ShardStore, coordinator: CoordinatorStore) {
    this.#shards = shards;
    this.#coordinator = coordinator;
  }

  /**
   * Accepts a bulk request: validates, dedupes, stores every valid payment in
   * its shard, records the request, and returns immediately. No remote call
   * happens here, that's the worker's job (this is the sync→async conversion).
   */
  async submitBulk(rawPayments: unknown[]): Promise<SubmitResult> {
    const requestId = newId();
    const rejected: { index: number; errors: string[] }[] = [];
    const byKey = new Map<string, PreparedPayment>();

    rawPayments.forEach((raw, index) => {
      const result = validatePayment(raw);
      if (!result.ok) {
        rejected.push({ index, errors: result.errors });
        return;
      }
      const p = result.payment;
      const idempotencyKey = deriveIdempotencyKey(p);
      // Dedupe within the batch so a repeated row is stored once.
      if (!byKey.has(idempotencyKey)) {
        byKey.set(idempotencyKey, {
          requestId,
          idempotencyKey,
          storeId: p.storeId,
          coffeeType: p.coffeeType,
          price: p.price,
          currency: p.currency,
          loyaltyCardId: p.loyaltyCardId,
        });
      }
    });

    const accepted = await this.#shards.insertPayments([...byKey.values()]);
    await this.#coordinator.createRequest(requestId, accepted);
    if (accepted === 0) await this.#coordinator.updateStatus(requestId, 'DONE');

    return { requestId, accepted, rejected };
  }

  /** Live status of a request, computed by scatter-gather across shards. */
  async getStatus(requestId: string, withPayments: boolean): Promise<StatusResult | null> {
    const record = await this.#coordinator.getRequest(requestId);
    if (!record) return null;

    const counts = await this.#shards.statusCounts(requestId);
    const status = deriveRequestStatus(record.totalPayments, counts);
    const view: StatusResult = { requestId, status, total: record.totalPayments, counts };
    if (withPayments) view.payments = await this.#shards.listPayments(requestId);
    return view;
  }
}
