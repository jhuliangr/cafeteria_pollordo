/** Shared domain types. */

/** A payment as accepted in a bulk request (mirrors homework 1's ValidPayment). */
export interface PaymentInput {
  storeId: string;
  coffeeType: string;
  price: string; // kept as string to preserve exact decimals, e.g. "3.50"
  currency: string;
  loyaltyCardId: string;
  /** Optional client-supplied key; otherwise derived deterministically. */
  idempotencyKey?: string;
}

export const PAYMENT_STATUSES = ['PENDING', 'PROCESSING', 'DONE', 'FAILED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const REQUEST_STATUSES = ['PENDING', 'PROCESSING', 'DONE', 'DONE_WITH_FAILURES'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** A payment row as stored on a shard. */
export interface PaymentRow {
  id: string;
  requestId: string;
  idempotencyKey: string;
  storeId: string;
  coffeeType: string;
  price: string;
  currency: string;
  loyaltyCardId: string;
  status: PaymentStatus;
  attempts: number;
  remotePaymentId: string | null;
  lastError: string | null;
}

/** Aggregated status of one bulk request, computed by scatter-gather. */
export interface RequestStatusView {
  requestId: string;
  status: RequestStatus;
  total: number;
  counts: Record<PaymentStatus, number>;
}
