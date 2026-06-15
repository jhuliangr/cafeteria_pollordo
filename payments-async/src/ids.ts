/** Identifier helpers: request/payment ids and deterministic idempotency keys. */

import { createHash, randomUUID } from 'node:crypto';
import type { PaymentInput } from './types.ts';

export const newId = (): string => randomUUID();

/**
 * Deterministic idempotency key when the client supplies none: re-submitting
 * the same logical payment yields the same key, so the remote Payments API
 * replays it instead of creating a duplicate (homework 1 semantics). Also used
 * as the shard key, so identical payments always route to the same shard.
 */
export function deriveIdempotencyKey(p: PaymentInput): string {
  if (p.idempotencyKey && p.idempotencyKey.trim() !== '') return p.idempotencyKey.trim();
  const material = [p.storeId, p.coffeeType, p.price, p.currency, p.loyaltyCardId].join('|');
  return createHash('sha256').update(material).digest('hex').slice(0, 32);
}
