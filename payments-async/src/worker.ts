/**
 * The async processor. On every tick it claims PENDING payments from each shard
 * (in parallel), pushes each to the remote Payments API, and records the
 * outcome (DONE + remote id, or FAILED). After a round it refreshes the rolled-
 * up status of every request it touched.
 *
 * This is the "async" half of the homework: the HTTP layer only enqueues into
 * the database and returns a request id immediately; all remote work happens
 * here, decoupled from the client, much like a GFS client's write returns once
 * data is durably staged, with replication/cleanup proceeding in the background.
 */

import type { Config } from './config.ts';
import { mapWithConcurrency } from './concurrency.ts';
import type { CoordinatorStore } from './db/coordinator.ts';
import type { ShardStore } from './db/shards.ts';
import { sendPayment, type RemoteClientOptions } from './remote/paymentsClient.ts';
import { deriveRequestStatus } from './status.ts';

export class Worker {
  readonly #shards: ShardStore;
  readonly #coordinator: CoordinatorStore;
  readonly #config: Config;
  readonly #remote: RemoteClientOptions;
  #timer: NodeJS.Timeout | null = null;
  #busy = false;

  constructor(shards: ShardStore, coordinator: CoordinatorStore, config: Config) {
    this.#shards = shards;
    this.#coordinator = coordinator;
    this.#config = config;
    this.#remote = {
      baseUrl: config.remotePaymentsUrl,
      maxRetries: config.workerMaxRetries,
      baseDelayMs: 200,
      maxDelayMs: 5_000,
      requestTimeoutMs: 10_000,
    };
  }

  async start(): Promise<void> {
    const reclaimed = await this.#shards.reclaimStale(this.#config.staleProcessingMs);
    if (reclaimed > 0) console.log(`[worker] reclaimed ${reclaimed} stale PROCESSING payment(s)`);
    this.#timer = setInterval(() => void this.tick(), this.#config.workerPollMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Processes one round across all shards. Returns how many payments it sent. */
  async tick(): Promise<number> {
    if (this.#busy) return 0; // never overlap ticks
    this.#busy = true;
    try {
      const touched = new Set<string>();
      const perShard = await Promise.all(
        Array.from({ length: this.#shards.shardCount }, (_, shardIndex) =>
          this.#processShard(shardIndex, touched),
        ),
      );
      const processed = perShard.reduce((a, b) => a + b, 0);
      await this.#refreshRequests(touched);
      return processed;
    } finally {
      this.#busy = false;
    }
  }

  async #processShard(shardIndex: number, touched: Set<string>): Promise<number> {
    const claimed = await this.#shards.claimPending(shardIndex, this.#config.workerBatch);
    if (claimed.length === 0) return 0;

    await mapWithConcurrency(claimed, this.#config.workerConcurrency, async (payment) => {
      touched.add(payment.requestId);
      const result = await sendPayment(payment, this.#remote);
      if (result.ok) {
        await this.#shards.markDone(shardIndex, payment.id, result.remotePaymentId);
      } else {
        await this.#shards.markFailed(shardIndex, payment.id, result.reason);
      }
    });
    return claimed.length;
  }

  async #refreshRequests(requestIds: Set<string>): Promise<void> {
    await Promise.all(
      [...requestIds].map(async (requestId) => {
        const record = await this.#coordinator.getRequest(requestId);
        if (!record) return;
        const counts = await this.#shards.statusCounts(requestId);
        const status = deriveRequestStatus(record.totalPayments, counts);
        if (status !== record.status) await this.#coordinator.updateStatus(requestId, status);
      }),
    );
  }
}
