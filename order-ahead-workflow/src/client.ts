/**
 * client.ts — CLI to drive the workflow from the outside: place an order,
 * send the external signals (barista, pickup, cancel, substitution) and query
 * live state. This stands in for the mobile app + the barista tablet.
 *
 * Usage:
 *   ts-node src/client.ts start [--scenario happy|f1|f2|f3|f4|f5] [--id ID]
 *   ts-node src/client.ts status        <ID>
 *   ts-node src/client.ts result        <ID>
 *   ts-node src/client.ts barista-start  <ID>
 *   ts-node src/client.ts ready          <ID> [count]
 *   ts-node src/client.ts collect        <ID>
 *   ts-node src/client.ts cancel         <ID> ["reason"]
 *   ts-node src/client.ts substitute     <ID> accept|decline
 */
import { Client, Connection } from '@temporalio/client';
import {
  TASK_QUEUE,
  OrderInput,
  OrderState,
  baristaStartedSignal,
  drinkReadySignal,
  pickedUpSignal,
  cancelSignal,
  substitutionDecisionSignal,
  getStateQuery,
} from './shared';

const WORKFLOW_TYPE = 'orderWorkflow';

// Short timers so demos run in seconds, not 30 minutes.
const DEMO_TIMERS = {
  substitutionDeadlineMs: 20_000,
  brewSlaMs: 20_000,
  pickupExpiryMs: 20_000,
};

function baseOrder(): OrderInput {
  return {
    storeId: 'store-london-01',
    customerId: 'cust-london-42',
    loyaltyCardId: 'card-london-777',
    currency: 'GBP',
    lines: [
      { coffeeType: 'LATTE', qty: 2 },
      { coffeeType: 'COLD_BREW', qty: 1 },
    ],
    timers: DEMO_TIMERS,
  };
}

function scenarioInput(scenario: string): OrderInput {
  const order = baseOrder();
  switch (scenario) {
    case 'happy':
    case 'f1': // payment timeout-then-succeed is driven by Toxiproxy, not flags
    case 'f4': // cancel-before-drinks is driven by the cancel signal
      return order;
    case 'f2':
      order.demo = { declinePayment: true };
      return order;
    case 'f3':
      order.demo = { outOfStock: 'COLD_BREW', substituteWith: 'AMERICANO' };
      return order;
    case 'f5':
      order.timers = { ...DEMO_TIMERS, pickupExpiryMs: 12_000 };
      return order;
    default:
      throw new Error(`unknown scenario "${scenario}"`);
  }
}

async function makeClient(): Promise<Client> {
  const connection = await Connection.connect({
    address: process.env.TEMPORAL_ADDRESS ?? 'localhost:7233',
  });
  return new Client({
    connection,
    namespace: process.env.TEMPORAL_NAMESPACE ?? 'default',
  });
}

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const cmd = process.argv[2];
  const client = await makeClient();

  switch (cmd) {
    case 'start': {
      const scenario = flag('scenario') ?? 'happy';
      const id = flag('id') ?? `order-${scenario}-${Date.now()}`;
      const input = scenarioInput(scenario);
      const handle = await client.workflow.start(WORKFLOW_TYPE, {
        taskQueue: TASK_QUEUE,
        workflowId: id,
        args: [input],
      });
      console.log(`started ${scenario} order`);
      console.log(`workflowId: ${handle.workflowId}`);
      console.log(`watch it:   ts-node src/client.ts status ${handle.workflowId}`);
      break;
    }
    case 'status': {
      const id = requireId();
      const state = await client.workflow.getHandle(id).query<OrderState, []>(getStateQuery);
      console.log(JSON.stringify(state, null, 2));
      break;
    }
    case 'result': {
      const id = requireId();
      const result = await client.workflow.getHandle(id).result();
      console.log(JSON.stringify(result, null, 2));
      break;
    }
    case 'barista-start': {
      await client.workflow.getHandle(requireId()).signal(baristaStartedSignal);
      console.log('sent baristaStarted');
      break;
    }
    case 'ready': {
      const id = requireId();
      const count = Number(process.argv[4] ?? '1');
      const handle = client.workflow.getHandle(id);
      for (let i = 0; i < count; i++) await handle.signal(drinkReadySignal);
      console.log(`sent drinkReady x${count}`);
      break;
    }
    case 'collect': {
      await client.workflow.getHandle(requireId()).signal(pickedUpSignal);
      console.log('sent pickedUp');
      break;
    }
    case 'cancel': {
      const id = requireId();
      const reason = process.argv[4] ?? 'customer changed their mind';
      await client.workflow.getHandle(id).signal(cancelSignal, reason);
      console.log('sent cancel');
      break;
    }
    case 'substitute': {
      const id = requireId();
      const decision = process.argv[4];
      if (decision !== 'accept' && decision !== 'decline') {
        throw new Error('substitute requires "accept" or "decline"');
      }
      await client.workflow.getHandle(id).signal(substitutionDecisionSignal, decision === 'accept');
      console.log(`sent substitutionDecision: ${decision}`);
      break;
    }
    default:
      console.error('unknown command. see header of src/client.ts for usage.');
      process.exit(1);
  }
  await client.connection.close();
}

function requireId(): string {
  const id = process.argv[3];
  if (!id) {
    console.error('missing <workflowId>');
    process.exit(1);
  }
  return id;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
