/**
 * Domain validation for a notebook row — a browser port of the csv-uploader's
 * `src/validate.ts`. Mirrors the constraints the cafeteria Pollordo Payments API
 * enforces (PaymentRequest + controller headers), so bad rows are reported up
 * front and never waste a network round-trip.
 */

import type { CsvRow } from './csv.ts';

/** Coffee varieties accepted by the Central System (CoffeeType enum). */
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

export type CoffeeType = (typeof COFFEE_TYPES)[number];

/** Columns we read from the CSV. `idempotencyKey` is optional. */
export const REQUIRED_COLUMNS = [
  'storeId',
  'coffeeType',
  'price',
  'currency',
  'loyaltyCardId',
] as const;

export type PaymentBody = {
  coffeeType: CoffeeType;
  price: string; // kept as string to preserve exact decimal (e.g. "3.50")
  currency: string;
  loyaltyCardId: string;
};

export type ValidPayment = {
  line: number;
  storeId: string;
  idempotencyKey?: string;
  body: PaymentBody;
};

export type RowError = {
  line: number;
  errors: string[];
};

export type ValidationOutcome =
  | { ok: true; payment: ValidPayment }
  | { ok: false; error: RowError };

const CURRENCY_RE = /^[A-Z]{3}$/;
const PRICE_RE = /^\d{1,10}(\.\d{1,2})?$/;

/** Returns the list of required columns missing from the header, if any. */
export function missingColumns(columns: string[]): string[] {
  return REQUIRED_COLUMNS.filter((c) => !columns.includes(c));
}

/** Validates a single parsed row into a ready-to-send payment or a list of errors. */
export function validateRow(row: CsvRow): ValidationOutcome {
  const v = row.values;
  const errors: string[] = [];

  const storeId = v.storeId ?? '';
  if (storeId.trim() === '') errors.push('storeId is required (maps to the Store-Id header)');

  const coffeeType = (v.coffeeType ?? '').toUpperCase();
  if (coffeeType === '') {
    errors.push('coffeeType is required');
  } else if (!COFFEE_TYPES.includes(coffeeType as CoffeeType)) {
    errors.push(`coffeeType "${v.coffeeType}" is not one of ${COFFEE_TYPES.join(', ')}`);
  }

  const price = (v.price ?? '').trim();
  if (price === '') {
    errors.push('price is required');
  } else if (!PRICE_RE.test(price)) {
    errors.push(`price "${v.price}" must be a positive number with at most 2 decimals`);
  } else if (Number(price) <= 0) {
    errors.push('price must be greater than zero');
  }

  const currency = (v.currency ?? '').trim().toUpperCase();
  if (currency === '') {
    errors.push('currency is required');
  } else if (!CURRENCY_RE.test(currency)) {
    errors.push(`currency "${v.currency}" must be a 3-letter ISO-4217 code, e.g. EUR`);
  }

  const loyaltyCardId = (v.loyaltyCardId ?? '').trim();
  if (loyaltyCardId === '') errors.push('loyaltyCardId is required');

  if (errors.length > 0) {
    return { ok: false, error: { line: row.line, errors } };
  }

  const idempotencyKey = (v.idempotencyKey ?? '').trim();
  return {
    ok: true,
    payment: {
      line: row.line,
      storeId,
      idempotencyKey: idempotencyKey === '' ? undefined : idempotencyKey,
      body: {
        coffeeType: coffeeType as CoffeeType,
        price,
        currency,
        loyaltyCardId,
      },
    },
  };
}
