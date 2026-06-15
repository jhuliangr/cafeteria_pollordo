/**
 * Environment → typed Config. The only module that reads process.env.
 * See .env.example for the full list and defaults.
 */

export interface Config {
  port: number;
  coordinatorDsn: string;
  shardDsns: string[];
  remotePaymentsUrl: string;
  workerPollMs: number;
  workerBatch: number;
  workerConcurrency: number;
  workerMaxRetries: number;
  staleProcessingMs: number;
}

function positiveInt(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

const DEFAULT_SHARDS =
  'postgres://payments:payments@localhost:5433/shard0,postgres://payments:payments@localhost:5434/shard1';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const shardDsns = (env.SHARD_DSNS ?? DEFAULT_SHARDS)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (shardDsns.length < 2) {
    throw new Error('SHARD_DSNS must list at least 2 shards (the homework requires >1 DB instance)');
  }

  return {
    port: positiveInt('PORT', env.PORT ?? '8090'),
    coordinatorDsn: env.COORDINATOR_DSN ?? 'postgres://payments:payments@localhost:5432/coordinator',
    shardDsns,
    remotePaymentsUrl: (env.REMOTE_PAYMENTS_URL ?? 'http://localhost:8080').replace(/\/$/, ''),
    workerPollMs: positiveInt('WORKER_POLL_MS', env.WORKER_POLL_MS ?? '1000'),
    workerBatch: positiveInt('WORKER_BATCH', env.WORKER_BATCH ?? '20'),
    workerConcurrency: positiveInt('WORKER_CONCURRENCY', env.WORKER_CONCURRENCY ?? '5'),
    workerMaxRetries: positiveInt('WORKER_MAX_RETRIES', env.WORKER_MAX_RETRIES ?? '4'),
    staleProcessingMs: positiveInt('STALE_PROCESSING_MS', env.STALE_PROCESSING_MS ?? '60000'),
  };
}
