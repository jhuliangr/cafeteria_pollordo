/**
 * Owns the connection pools: one for the coordinator ("master") and one per
 * shard ("chunkserver"). Everything else borrows pools from here, so there is
 * a single place that knows the cluster topology.
 */

import pg from 'pg';
import type { Config } from '../config.ts';

// pg returns NUMERIC as a string by default exactly what we want for prices,
// so no parser override is needed (keeps "3.50" intact).

export class Pools {
  readonly coordinator: pg.Pool;
  readonly shards: pg.Pool[];

  constructor(config: Config) {
    this.coordinator = new pg.Pool({ connectionString: config.coordinatorDsn });
    this.shards = config.shardDsns.map((dsn) => new pg.Pool({ connectionString: dsn }));
  }

  get shardCount(): number {
    return this.shards.length;
  }

  async end(): Promise<void> {
    await Promise.all([this.coordinator.end(), ...this.shards.map((p) => p.end())]);
  }
}
