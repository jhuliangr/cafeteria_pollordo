/**
 * activities.ts — the side-effecting steps. Activities are where ALL
 * non-determinism lives: network calls, randomness, clocks. They are retried
 * by Temporal according to the workflow's retry policy and must be idempotent
 * where a retry could otherwise duplicate an effect (payment!).
 */
import { Context, ApplicationFailure } from '@temporalio/activity';
import {
  OrderInput,
  PaymentRecord,
  PricedLine,
  PRICE_LIST,
} from './shared';

/** Base URL of the Payments API. Point at Toxiproxy (:9091) for fault demos. */
const PAYMENTS_BASE_URL =
  process.env.PAYMENTS_BASE_URL ?? 'http://localhost:9091';

function log(msg: string) {
  Context.current().log.info(`[activity] ${msg}`);
}

/** The current workflow's id — used to derive deterministic ids/keys. */
function wfId(): string {
  return Context.current().info.workflowExecution?.workflowId ?? 'unknown';
}

// ---------------------------------------------------------------------------
// 1. Validate & price
// ---------------------------------------------------------------------------
export async function validateAndPrice(
  input: OrderInput,
): Promise<{ pricedLines: PricedLine[]; total: number }> {
  if (input.demo?.storeClosed) {
    // Permanent business failure -> do not retry.
    throw ApplicationFailure.create({
      type: 'StoreClosed',
      message: `Store ${input.storeId} is closed`,
      nonRetryable: true,
    });
  }
  const pricedLines: PricedLine[] = input.lines.map((l) => {
    const unitPrice = PRICE_LIST[l.coffeeType];
    if (unitPrice == null) {
      throw ApplicationFailure.create({
        type: 'UnknownCoffeeType',
        message: `Unknown coffee type ${l.coffeeType}`,
        nonRetryable: true,
      });
    }
    if (l.qty <= 0) {
      throw ApplicationFailure.create({
        type: 'InvalidQuantity',
        message: `Invalid quantity ${l.qty} for ${l.coffeeType}`,
        nonRetryable: true,
      });
    }
    return { ...l, unitPrice, lineTotal: round2(unitPrice * l.qty) };
  });
  const total = round2(pricedLines.reduce((s, l) => s + l.lineTotal, 0));
  log(`validated & priced ${pricedLines.length} line(s), total ${total}`);
  return { pricedLines, total };
}

// ---------------------------------------------------------------------------
// 2. Inventory reserve / release  (compensable)
// ---------------------------------------------------------------------------
export async function reserveInventory(
  input: OrderInput,
  lines: PricedLine[],
): Promise<{ reservationId: string }> {
  const out = input.demo?.outOfStock;
  if (out && lines.some((l) => l.coffeeType === out)) {
    throw ApplicationFailure.create({
      type: 'OutOfStock',
      message: `Out of stock: ${out}`,
      nonRetryable: true,
      details: [out],
    });
  }
  const reservationId = `resv-${wfId()}`;
  log(`reserved inventory ${reservationId} for ${lines.length} line(s)`);
  return { reservationId };
}

export async function releaseInventory(reservationId: string): Promise<void> {
  // Compensating action for reserveInventory.
  log(`released inventory reservation ${reservationId}`);
}

// ---------------------------------------------------------------------------
// 3. Payment  (idempotent; calls the hw1 Payments API; compensable by refund)
// ---------------------------------------------------------------------------
/**
 * Charges every line of the order against the hw1 Payments API.
 *
 * Idempotency: the Idempotency-Key for each line is DETERMINISTIC
 * (`${workflowId}:${coffeeType}`). If Temporal retries this activity after a
 * timeout, the same keys are reused, so the server replays the original
 * payment (HTTP 200) instead of creating a duplicate (HTTP 201). => exactly
 * one charge per line, no matter how many times we retry. (F1)
 */
export async function takePayment(
  input: OrderInput,
  lines: PricedLine[],
): Promise<PaymentRecord[]> {
  const id = wfId();

  if (input.demo?.declinePayment) {
    // Permanent decline from the issuer -> never retry. (F2)
    throw ApplicationFailure.create({
      type: 'PaymentDeclined',
      message: 'Card permanently declined by issuer',
      nonRetryable: true,
    });
  }

  const records: PaymentRecord[] = [];
  for (const line of lines) {
    const idempotencyKey = `${id}:${line.coffeeType}`;
    const rec = await postPayment(input, line, idempotencyKey);
    records.push(rec);
    // Heartbeat so a long multi-line charge stays observably alive.
    Context.current().heartbeat({ charged: records.length });
  }
  log(`charged ${records.length} line(s) for store ${input.storeId}`);
  return records;
}

async function postPayment(
  input: OrderInput,
  line: PricedLine,
  idempotencyKey: string,
): Promise<PaymentRecord> {
  const url = `${PAYMENTS_BASE_URL}/api/v1/payments`;
  // Tie fetch lifetime to the activity: if Temporal times out / cancels the
  // activity, abort the in-flight request so the retry starts cleanly.
  const res = await fetch(url, {
    method: 'POST',
    signal: Context.current().cancellationSignal,
    headers: {
      'Content-Type': 'application/json',
      'Store-Id': input.storeId,
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      coffeeType: line.coffeeType,
      price: line.lineTotal,
      currency: input.currency,
      loyaltyCardId: input.loyaltyCardId,
    }),
  });

  if (res.status === 200 || res.status === 201) {
    const body = (await res.json()) as { paymentId: string };
    return {
      paymentId: body.paymentId,
      coffeeType: line.coffeeType,
      amount: line.lineTotal,
      replayed: res.status === 200, // 200 => idempotent replay of an existing payment
    };
  }
  if (res.status >= 400 && res.status < 500) {
    // Bad request / business rejection -> permanent.
    const text = await safeText(res);
    throw ApplicationFailure.create({
      type: 'PaymentRejected',
      message: `Payments API rejected charge (${res.status}): ${text}`,
      nonRetryable: true,
    });
  }
  // 5xx / unexpected -> transient, let Temporal retry.
  throw new Error(`Payments API transient error ${res.status}`);
}

export async function refundPayment(
  payments: PaymentRecord[],
): Promise<void> {
  // Compensating action for takePayment. The hw1 API has no refund endpoint,
  // so in this demo we record the reversal. In production this would POST to
  // the Payments refund/void API with its own Idempotency-Key.
  for (const p of payments) {
    log(`REFUND issued for payment ${p.paymentId} (${p.amount} ${p.coffeeType})`);
  }
}

// ---------------------------------------------------------------------------
// 4. Barista handoff
// ---------------------------------------------------------------------------
export async function handToBarista(
  input: OrderInput,
  lines: PricedLine[],
): Promise<void> {
  const drinks = lines.reduce((s, l) => s + l.qty, 0);
  log(`ticket handed to barista queue at ${input.storeId}: ${drinks} drink(s)`);
}

// ---------------------------------------------------------------------------
// 5. Customer notifications (push)
// ---------------------------------------------------------------------------
export async function notifyCustomer(
  customerId: string,
  message: string,
): Promise<void> {
  log(`PUSH -> ${customerId}: ${message}`);
}

// ---------------------------------------------------------------------------
// 6. Loyalty accrual (hw1 loyalty)  &  escalation
// ---------------------------------------------------------------------------
export async function accrueLoyalty(
  loyaltyCardId: string,
  total: number,
): Promise<number> {
  // 1 point per whole unit of currency spent.
  const points = Math.floor(total);
  log(`accrued ${points} loyalty point(s) to card ${loyaltyCardId}`);
  return points;
}

export async function escalateOrder(
  customerId: string,
  kind: 'BREW_SLA_BREACH',
): Promise<void> {
  log(`ESCALATION (${kind}): notifying store manager and comping customer ${customerId}`);
}

// ---------------------------------------------------------------------------
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 200);
  } catch {
    return '<no body>';
  }
}
