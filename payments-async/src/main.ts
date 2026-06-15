/**
 * Composition root: load config, wire the cluster (coordinator + shards),
 * migrate, start the async worker and the HTTP API, and shut down cleanly.
 *
 * Architecture:
 *   HTTP API: accepts bulk requests, returns a request id (the control plane)
 *   Coordinator DB: request metadata only          ("GFS master")
 *   Shard DBs: the payments, sharded by key    ("chunkservers")
 *   Worker async: send each payment to the remote system, mark done
 */

import { loadConfig } from './config.ts';
import { CoordinatorStore } from './db/coordinator.ts';
import { migrate } from './db/migrate.ts';
import { Pools } from './db/pools.ts';
import { ShardStore } from './db/shards.ts';
import { createServer } from './http/server.ts';
import { PaymentsService } from './service.ts';
import { Worker } from './worker.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  const pools = new Pools(config);

  await migrate(pools);

  const shards = new ShardStore(pools.shards);
  const coordinator = new CoordinatorStore(pools.coordinator);
  const service = new PaymentsService(shards, coordinator);
  const worker = new Worker(shards, coordinator, config);

  await worker.start();

  const server = createServer(service, pools, config);
  server.listen(config.port, () => {
    console.log(`payments-async listening on http://localhost:${config.port}`);
    console.log(`  shards=${pools.shardCount} remote=${config.remotePaymentsUrl}`);
    console.log(`  POST /requests · GET /requests/:id · GET /healthz`);
  });

  const shutdown = async (signal: string) => {
    console.log(`\n[main] ${signal} shutting down`);
    worker.stop();
    server.close();
    await pools.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[main] fatal:', err);
  process.exit(1);
});
