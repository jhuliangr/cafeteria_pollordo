/**
 * shared.ts — types, signal/query definitions and constants shared by the
 * workflow, the activities and the CLI client.
 *
 * NOTE: This module is imported by deterministic workflow code, so it must
 * contain ONLY pure data/type declarations — no I/O, no Date.now(), no random.
 */
import { defineSignal, defineQuery } from '@temporalio/workflow';

/** Coffee types accepted by the hw1 Payments API (must match CoffeeType.java). */
export type CoffeeType =
  | 'ESPRESSO'
  | 'DOUBLE_ESPRESSO'
  | 'AMERICANO'
  | 'LATTE'
  | 'CAPPUCCINO'
  | 'FLAT_WHITE'
  | 'MOCHA'
  | 'CORTADO'
  | 'MACCHIATO'
  | 'COLD_BREW';

/** Unit price list (GBP). Drives validate-&-price; kept here so it is shared. */
export const PRICE_LIST: Record<CoffeeType, number> = {
  ESPRESSO: 2.2,
  DOUBLE_ESPRESSO: 2.6,
  AMERICANO: 2.8,
  LATTE: 3.5,
  CAPPUCCINO: 3.4,
  FLAT_WHITE: 3.6,
  MOCHA: 3.9,
  CORTADO: 3.0,
  MACCHIATO: 2.9,
  COLD_BREW: 3.7,
};

export interface OrderLine {
  coffeeType: CoffeeType;
  qty: number;
}

/** A priced line, produced by the validate-&-price activity. */
export interface PricedLine extends OrderLine {
  unitPrice: number;
  lineTotal: number;
}

/**
 * Demo levers. These let the graded demo deterministically trigger each
 * failure scenario without code changes. In production none of these exist —
 * the real activities would just call the real systems.
 */
export interface DemoFlags {
  /** F-validate: pretend store-london-01 is closed -> order FAILED. */
  storeClosed?: boolean;
  /** F3: this coffee type is out of stock at the store on first reserve. */
  outOfStock?: CoffeeType;
  /** F3: the substitute the store offers for the out-of-stock item. */
  substituteWith?: CoffeeType;
  /** F2: the Payments API permanently declines the charge. */
  declinePayment?: boolean;
}

/** Tunable durations (ms). Defaulted small-ish so demos do not take 30 min. */
export interface Timers {
  /** F3: how long the customer has to accept/decline a substitution. */
  substitutionDeadlineMs: number;
  /** Brew SLA: barista must finish within this or the order is escalated. */
  brewSlaMs: number;
  /** F5: pickup window; after this the order is ABANDONED. */
  pickupExpiryMs: number;
}

export const DEFAULT_TIMERS: Timers = {
  substitutionDeadlineMs: 2 * 60_000, // 2 min
  brewSlaMs: 10 * 60_000, // 10 min
  pickupExpiryMs: 30 * 60_000, // 30 min
};

/** Everything needed to start one Order workflow instance. */
export interface OrderInput {
  storeId: string; // e.g. "store-london-01"
  customerId: string;
  loyaltyCardId: string;
  currency: string; // ISO-4217, e.g. "GBP"
  lines: OrderLine[];
  timers?: Partial<Timers>;
  demo?: DemoFlags;
}

export type OrderStatus =
  | 'PLACED'
  | 'VALIDATING'
  | 'RESERVING_INVENTORY'
  | 'AWAITING_SUBSTITUTION'
  | 'AWAITING_PAYMENT'
  | 'IN_PREPARATION'
  | 'READY_FOR_PICKUP'
  | 'COLLECTED'
  | 'ACCRUING_LOYALTY'
  // terminal:
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'ABANDONED';

export interface PaymentRecord {
  paymentId: string;
  coffeeType: CoffeeType;
  amount: number;
  replayed: boolean; // true if the Payments API echoed an existing payment
}

/** Snapshot returned by the getState query — the single source of truth. */
export interface OrderState {
  status: OrderStatus;
  total: number;
  currency: string;
  pricedLines: PricedLine[];
  reservationId?: string;
  payments: PaymentRecord[];
  drinksReady: number;
  drinksTotal: number;
  baristaStarted: boolean;
  loyaltyPointsAccrued: number;
  escalated: boolean;
  substitutionOffered?: { from: CoffeeType; to: CoffeeType };
  history: string[]; // human-readable timeline for the demo
}

export interface OrderResult {
  status: OrderStatus;
  total: number;
  payments: PaymentRecord[];
  loyaltyPointsAccrued: number;
  refunded: boolean;
  history: string[];
}

// ---------------------------------------------------------------------------
// Signals (external events the workflow reacts to) and Queries (read state).
// ---------------------------------------------------------------------------

/** Barista pressed "start" on the ticket — starts the brew-SLA clock. */
export const baristaStartedSignal = defineSignal('baristaStarted');

/** Barista marked one more drink ready. Send once per drink. */
export const drinkReadySignal = defineSignal('drinkReady');

/** Customer physically collected the order. */
export const pickedUpSignal = defineSignal('pickedUp');

/** Customer cancels. May arrive at any time; policy differs by phase. */
export const cancelSignal = defineSignal<[reason: string]>('cancel');

/** Customer answered the substitution offer (true = accept, false = decline). */
export const substitutionDecisionSignal =
  defineSignal<[accepted: boolean]>('substitutionDecision');

/** Read the full order state — the workflow is the single source of truth. */
export const getStateQuery = defineQuery<OrderState>('getState');

export const TASK_QUEUE = 'order-ahead';
