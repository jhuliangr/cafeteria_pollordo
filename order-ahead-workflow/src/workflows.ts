/**
 * workflows.ts — the durable Order orchestration.
 *
 * DETERMINISM: every line in this file must produce the same result when
 * replayed from history. So there is NO I/O, NO Date.now(), NO Math.random(),
 * NO direct fetch here. Time comes from `sleep`/`condition` timeouts, effects
 * come from `proxyActivities`, "now" comes from the event history. All the
 * messy real-world stuff lives in activities.ts.
 *
 * This one workflow instance is the single source of truth for an order, and
 * it stays alive from "placed" until a terminal state (COMPLETED / FAILED /
 * CANCELLED / ABANDONED) — possibly 30+ minutes — surviving worker restarts.
 */
import {
  proxyActivities,
  setHandler,
  condition,
  log,
  ApplicationFailure,
  isCancellation,
} from '@temporalio/workflow';
import type * as activities from './activities';
import {
  OrderInput,
  OrderResult,
  OrderState,
  OrderStatus,
  PaymentRecord,
  PricedLine,
  PRICE_LIST,
  DEFAULT_TIMERS,
  Timers,
  baristaStartedSignal,
  drinkReadySignal,
  pickedUpSignal,
  cancelSignal,
  substitutionDecisionSignal,
  getStateQuery,
} from './shared';

// Per-activity retry/timeout policies. Payment gets a short start-to-close so a
// slow/blackholed Payments API trips a retry rather than hanging. (F1)
const { takePayment } = proxyActivities<typeof activities>({
  startToCloseTimeout: '5 seconds',
  retry: {
    initialInterval: '1 second',
    backoffCoefficient: 2,
    maximumInterval: '10 seconds',
    maximumAttempts: 12,
    // PaymentDeclined / PaymentRejected are thrown nonRetryable from the
    // activity, so they short-circuit this policy regardless.
  },
});

const {
  validateAndPrice,
  reserveInventory,
  releaseInventory,
  refundPayment,
  handToBarista,
  notifyCustomer,
  accrueLoyalty,
  escalateOrder,
} = proxyActivities<typeof activities>({
  startToCloseTimeout: '30 seconds',
  retry: { initialInterval: '1 second', maximumAttempts: 5 },
});

export async function orderWorkflow(input: OrderInput): Promise<OrderResult> {
  const timers: Timers = { ...DEFAULT_TIMERS, ...(input.timers ?? {}) };

  // ---- Mutable state (the source of truth, exposed via the getState query) --
  const state: OrderState = {
    status: 'PLACED',
    total: 0,
    currency: input.currency,
    pricedLines: [],
    payments: [],
    drinksReady: 0,
    drinksTotal: input.lines.reduce((s, l) => s + l.qty, 0),
    baristaStarted: false,
    loyaltyPointsAccrued: 0,
    escalated: false,
    history: [],
  };
  const setStatus = (s: OrderStatus, note?: string) => {
    state.status = s;
    state.history.push(note ? `${s}: ${note}` : s);
    log.info(`order ${s}${note ? ` — ${note}` : ''}`);
  };

  // ---- Signal inputs --------------------------------------------------------
  let cancelRequested = false;
  let cancelReason = '';
  let pickedUp = false;
  let substitutionDecision: boolean | null = null;

  setHandler(cancelSignal, (reason) => {
    if (!cancelRequested) {
      cancelRequested = true;
      cancelReason = reason;
      state.history.push(`SIGNAL cancel: ${reason}`);
    }
  });
  setHandler(baristaStartedSignal, () => {
    state.baristaStarted = true;
    state.history.push('SIGNAL baristaStarted');
  });
  setHandler(drinkReadySignal, () => {
    state.drinksReady = Math.min(state.drinksReady + 1, state.drinksTotal);
    state.history.push(`SIGNAL drinkReady (${state.drinksReady}/${state.drinksTotal})`);
  });
  setHandler(pickedUpSignal, () => {
    pickedUp = true;
    state.history.push('SIGNAL pickedUp');
  });
  setHandler(substitutionDecisionSignal, (accepted) => {
    substitutionDecision = accepted;
    state.history.push(`SIGNAL substitutionDecision: ${accepted ? 'accept' : 'decline'}`);
  });
  setHandler(getStateQuery, () => state);

  // ---- Compensation helper (saga) -------------------------------------------
  // Runs the registered compensations in reverse on any abort path. Inventory
  // and payment are the two compensable steps.
  const compensate = async (opts: { refund: boolean; release: boolean }) => {
    if (opts.refund && state.payments.length > 0) {
      await refundPayment(state.payments);
      state.history.push('COMPENSATE refundPayment');
    }
    if (opts.release && state.reservationId) {
      await releaseInventory(state.reservationId);
      state.history.push('COMPENSATE releaseInventory');
    }
  };

  const finish = (status: OrderStatus, refunded: boolean): OrderResult => ({
    status,
    total: state.total,
    payments: state.payments,
    loyaltyPointsAccrued: state.loyaltyPointsAccrued,
    refunded,
    history: state.history,
  });

  try {
    // === 1. Validate & price ===============================================
    setStatus('VALIDATING');
    try {
      const priced = await validateAndPrice(input);
      state.pricedLines = priced.pricedLines;
      state.total = priced.total;
    } catch (err) {
      // Permanent validation failure (store closed, unknown coffee, ...).
      setStatus('FAILED', describe(err));
      await notifyCustomer(input.customerId, `Sorry — we couldn't place your order: ${describe(err)}`);
      return finish('FAILED', false);
    }
    if (cancelRequested) return await cancelBeforePayment();

    // === 2. Reserve inventory (+ F3 substitution flow) =====================
    setStatus('RESERVING_INVENTORY');
    let reserved = await tryReserve(state.pricedLines);
    if (!reserved) {
      // Out of stock -> offer a substitution and wait (with a deadline).
      const resolution = await handleOutOfStock();
      if (resolution.outcome !== 'reserved') {
        // declined / timed out / cancelled -> nothing charged yet, just release
        // (no-op) and close. (F3)
        setStatus('CANCELLED', resolution.reason);
        await notifyCustomer(input.customerId, `Order cancelled: ${resolution.reason}`);
        await compensate({ refund: true, release: true });
        return finish('CANCELLED', false);
      }
    }
    if (cancelRequested) return await cancelBeforePayment();

    // === 3. Take payment ===================================================
    setStatus('AWAITING_PAYMENT');
    try {
      const payments = await takePayment(input, state.pricedLines);
      state.payments = payments;
      const replayed = payments.some((p) => p.replayed);
      setStatus('AWAITING_PAYMENT', `paid${replayed ? ' (idempotent replay seen — exactly one charge)' : ''}`);
    } catch (err) {
      if (isPermanentPaymentFailure(err)) {
        // F2: permanently declined -> release inventory, notify, FAILED, no loyalty.
        setStatus('FAILED', describe(err));
        await notifyCustomer(input.customerId, `Payment failed: ${describe(err)}. Your order was not placed.`);
        await compensate({ refund: false, release: true });
        return finish('FAILED', false);
      }
      throw err; // unexpected — let it bubble (and retry/replay)
    }
    if (cancelRequested) return await cancelBeforePayment();

    // === 4. Barista preparation (+ brew-SLA escalation) ====================
    setStatus('IN_PREPARATION', 'ticket sent to barista');
    await handToBarista(input, state.pricedLines);
    await notifyCustomer(input.customerId, "We're making your drinks ☕");

    const drinksMade = await waitForDrinks(timers.brewSlaMs);
    if (!drinksMade) {
      // The only way out of waitForDrinks without drinks is a cancel. The
      // drinks are NOT made yet -> full refund + release. (F4)
      return await cancelBeforePayment(); // refunds because payment already recorded
    }

    // === 5. Ready for pickup ===============================================
    setStatus('READY_FOR_PICKUP');
    await notifyCustomer(input.customerId, 'Ready for pickup! 🎉');

    // === 6. Wait for pickup (or abandon / late cancel) =====================
    const collected = await condition(
      () => pickedUp || cancelRequested,
      timers.pickupExpiryMs,
    );
    if (!collected) {
      // F5: pickup window elapsed -> ABANDONED. Drinks made & paid: waste
      // policy = no refund, record waste.
      setStatus('ABANDONED', 'pickup window expired');
      await notifyCustomer(input.customerId, 'Your order expired and was discarded (no refund — drinks were made).');
      return finish('ABANDONED', false);
    }
    if (cancelRequested && !pickedUp) {
      // Late cancel AFTER drinks were made -> waste policy: charge stands,
      // no refund, no inventory release (already consumed).
      setStatus('CANCELLED', `late cancel after drinks made: ${cancelReason}`);
      await notifyCustomer(input.customerId, 'Order cancelled. Drinks were already made, so no refund (waste policy).');
      return finish('CANCELLED', false);
    }

    setStatus('COLLECTED');

    // === 7. Loyalty + close ================================================
    setStatus('ACCRUING_LOYALTY');
    state.loyaltyPointsAccrued = await accrueLoyalty(input.loyaltyCardId, state.total);
    setStatus('COMPLETED');
    await notifyCustomer(input.customerId, `Enjoy! ${state.loyaltyPointsAccrued} loyalty points added.`);
    return finish('COMPLETED', false);
  } catch (err) {
    if (isCancellation(err)) {
      // Workflow-level cancellation (distinct from the customer cancel signal):
      // best-effort compensate everything we did.
      setStatus('CANCELLED', 'workflow cancelled');
      await compensate({ refund: true, release: true });
      return finish('CANCELLED', state.payments.length > 0);
    }
    throw err;
  }

  // ---- Local helpers (closures over state; deterministic) ------------------

  /** Reserve; returns false on OutOfStock (so caller can offer a substitution). */
  async function tryReserve(lines: PricedLine[]): Promise<boolean> {
    try {
      const { reservationId } = await reserveInventory(input, lines);
      state.reservationId = reservationId;
      return true;
    } catch (err) {
      if (errType(err) === 'OutOfStock') return false;
      throw err;
    }
  }

  /** F3: notify substitution offer, await decision with deadline, re-reserve. */
  async function handleOutOfStock(): Promise<{ outcome: 'reserved' | 'declined' | 'timeout' | 'cancelled'; reason: string }> {
    const from = input.demo!.outOfStock!;
    const to = input.demo?.substituteWith;
    if (!to) {
      return { outcome: 'declined', reason: `${from} out of stock, no substitute available` };
    }
    state.substitutionOffered = { from, to };
    setStatus('AWAITING_SUBSTITUTION', `offer ${from} -> ${to}`);
    await notifyCustomer(input.customerId, `${from} is out of stock. Swap for ${to}? Reply within the deadline.`);

    const answered = await condition(
      () => substitutionDecision !== null || cancelRequested,
      timers.substitutionDeadlineMs,
    );
    if (cancelRequested) return { outcome: 'cancelled', reason: cancelReason || 'cancelled during substitution' };
    if (!answered) return { outcome: 'timeout', reason: 'no substitution response within deadline' };
    if (substitutionDecision === false) return { outcome: 'declined', reason: 'substitution declined' };

    // Accepted: swap the out-of-stock line to the substitute and re-reserve.
    const swapped: PricedLine[] = state.pricedLines.map((l) =>
      l.coffeeType === from ? { ...l, coffeeType: to } : l,
    );
    // re-price the swapped line via the shared price list (done in workflow:
    // PRICE_LIST is pure data, safe & deterministic).
    state.pricedLines = swapped.map((l) => repriceLine(l));
    state.total = round2(state.pricedLines.reduce((s, l) => s + l.lineTotal, 0));
    const ok = await tryReserve(state.pricedLines);
    if (!ok) return { outcome: 'declined', reason: `${to} also out of stock` };
    setStatus('RESERVING_INVENTORY', `substituted ${from} -> ${to}`);
    return { outcome: 'reserved', reason: 'substitution accepted' };
  }

  /**
   * Wait until all drinks are ready. Races: drinks-ready vs cancel vs brew-SLA.
   * On SLA breach we escalate ONCE then keep waiting. Returns true if all
   * drinks were made, false if a cancel interrupted before completion.
   */
  async function waitForDrinks(slaMs: number): Promise<boolean> {
    const allReady = () => state.drinksReady >= state.drinksTotal;
    const within = await condition(() => allReady() || cancelRequested, slaMs);
    if (allReady()) return true;
    if (cancelRequested) return false;
    // SLA breached and still not ready and not cancelled -> escalate, keep waiting.
    state.escalated = true;
    setStatus('IN_PREPARATION', 'brew SLA breached — escalating');
    await escalateOrder(input.customerId, 'BREW_SLA_BREACH');
    await notifyCustomer(input.customerId, 'Sorry your drinks are taking a while — a manager has been notified and you have been comped.');
    await condition(() => allReady() || cancelRequested); // no deadline now
    return allReady();
  }

  /** Cancel/refund path used before pickup (full refund + release inventory). */
  async function cancelBeforePayment(): Promise<OrderResult> {
    setStatus('CANCELLED', cancelReason || 'cancelled by customer');
    const refunding = state.payments.length > 0;
    await compensate({ refund: true, release: true });
    await notifyCustomer(input.customerId, refunding ? 'Order cancelled and refunded.' : 'Order cancelled.');
    return finish('CANCELLED', refunding);
  }
}

// ---- pure helpers (deterministic) ------------------------------------------
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
function repriceLine(l: PricedLine): PricedLine {
  const unitPrice = PRICE_LIST[l.coffeeType];
  return { ...l, unitPrice, lineTotal: round2(unitPrice * l.qty) };
}
/**
 * Activity failures reach the workflow wrapped in an ActivityFailure whose
 * `.cause` is the ApplicationFailure we threw. Walk the cause chain to find it.
 */
function appFailure(err: unknown): ApplicationFailure | undefined {
  let cur: unknown = err;
  for (let i = 0; i < 10 && cur; i++) {
    if (cur instanceof ApplicationFailure) return cur;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}
function errType(err: unknown): string | undefined {
  return appFailure(err)?.type ?? undefined;
}
function isPermanentPaymentFailure(err: unknown): boolean {
  const t = errType(err);
  return t === 'PaymentDeclined' || t === 'PaymentRejected';
}
function describe(err: unknown): string {
  const af = appFailure(err);
  if (af) return af.message ?? af.type ?? 'error';
  if (err instanceof Error) return err.message;
  return String(err);
}
