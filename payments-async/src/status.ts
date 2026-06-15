/** Rolls per-payment status counts up into a single request status. */

import type { PaymentStatus, RequestStatus } from './types.ts';

export function deriveRequestStatus(
  total: number,
  counts: Record<PaymentStatus, number>,
): RequestStatus {
  if (total === 0) return 'DONE';
  if (counts.DONE === total) return 'DONE';
  const terminal = counts.DONE + counts.FAILED;
  if (terminal === total) return 'DONE_WITH_FAILURES'; // all settled, at least one FAILED
  if (counts.PROCESSING > 0 || terminal > 0) return 'PROCESSING';
  return 'PENDING';
}
