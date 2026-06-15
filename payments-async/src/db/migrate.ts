/**
 * Applies the schema to the coordinator and every shard. Idempotent (all
 * statements are CREATE ... IF NOT EXISTS), so it is safe to run on every
 * startup as well as standalone via `npm run migrate`.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from '../config.ts';
import { Pools } from './pools.ts';

const here = dirname(fileURLToPath(import.meta.url));
const schemaDir = join(here, '..', '..', 'schema');

export async function migrate(pools: Pools): Promise<void> {
  const coordinatorSql = await readFile(join(schemaDir, 'coordinator.sql'), 'utf8');
  const shardSql = await readFile(join(schemaDir, 'shard.sql'), 'utf8');

  await pools.coordinator.query(coordinatorSql);
  await Promise.all(pools.shards.map((shard) => shard.query(shardSql)));
  console.log(`[migrate] coordinator + ${pools.shardCount} shard(s) ready`);
}

// Allow running this file directly: `node src/db/migrate.ts`.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const pools = new Pools(loadConfig());
  migrate(pools)
    .then(() => pools.end())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[migrate] failed:', err);
      process.exit(1);
    });
}
