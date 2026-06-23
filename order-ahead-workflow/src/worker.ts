/**
 * worker.ts — hosts the workflow code + activity implementations and polls the
 * task queue. Killing and restarting this process mid-order is exactly the F6
 * crash test: Temporal persists workflow history server-side, so on restart the
 * worker replays the workflow back to where it was — no double charge, no lost
 * state.
 */
import { Worker, NativeConnection } from '@temporalio/worker';
import * as activities from './activities';
import { TASK_QUEUE } from './shared';

async function run() {
  const address = process.env.TEMPORAL_ADDRESS ?? 'localhost:7233';
  const connection = await NativeConnection.connect({ address });

  const worker = await Worker.create({
    connection,
    namespace: process.env.TEMPORAL_NAMESPACE ?? 'default',
    taskQueue: TASK_QUEUE,
    workflowsPath: require.resolve('./workflows'),
    activities,
  });

  console.log(`[worker] polling task queue "${TASK_QUEUE}" at ${address}`);
  console.log('[worker] payments target:', process.env.PAYMENTS_BASE_URL ?? 'http://localhost:9091');
  await worker.run();
}

run().catch((err) => {
  console.error('[worker] fatal', err);
  process.exit(1);
});
