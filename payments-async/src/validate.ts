/** Server-side payment validation mirrors homework 1's rules and the remote
 * PaymentRequest constraints, so bad rows are rejected before they ever reach a
 * shard or the remote API. */

import type { PaymentInput } from './types.ts';

export const COFFEE_TYPES = [
  'ESPRESSO',
  'DOUBLE_ESPRESSO',
  'AMERICANO',
  'LATTE',
  'CAPPUCCINO',
  'FLAT_WHITE',
  'MOCHA',
  'CORTADO',
  'MACCHIATO',
  'COLD_BREW',
] as const;

const CURRENCY_RE = /^[A-Z]{3}$/;
const PRICE_RE = /^\d{1,10}(\.\d{1,2})?$/;

export type ValidationResult =
  | { ok: true; payment: PaymentInput }
  | { ok: false; errors: string[] };

export function validatePayment(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, errors: ['payment must be an object'] };
  }
  const p = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  const storeId = str(p.storeId);
  if (storeId === '') errors.push('storeId is required');

  const coffeeType = str(p.coffeeType).toUpperCase();
  if (coffeeType === '') errors.push('coffeeType is required');
  else if (!COFFEE_TYPES.includes(coffeeType as (typeof COFFEE_TYPES)[number]))
    errors.push(`coffeeType "${coffeeType}" is not a valid CoffeeType`);

  const price = str(p.price);
  if (price === '') errors.push('price is required');
  else if (!PRICE_RE.test(price)) errors.push('price must be positive with at most 2 decimals');
  else if (Number(price) <= 0) errors.push('price must be greater than zero');

  const currency = str(p.currency).toUpperCase();
  if (currency === '') errors.push('currency is required');
  else if (!CURRENCY_RE.test(currency)) errors.push('currency must be a 3-letter ISO-4217 code');

  const loyaltyCardId = str(p.loyaltyCardId);
  if (loyaltyCardId === '') errors.push('loyaltyCardId is required');

  if (errors.length > 0) return { ok: false, errors };

  const idempotencyKey = str(p.idempotencyKey);
  return {
    ok: true,
    payment: {
      storeId,
      coffeeType,
      price,
      currency,
      loyaltyCardId,
      idempotencyKey: idempotencyKey === '' ? undefined : idempotencyKey,
    },
  };
}
