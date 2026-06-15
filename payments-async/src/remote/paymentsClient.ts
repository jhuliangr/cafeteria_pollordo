/**
 * Client for the remote StarHarbour Payments API a server-side port of
 * homework 1's reliable-delivery logic:
 *   - each payment carries its Idempotency-Key, so a retry never duplicates;
 *   - transient failures (network, timeout, 5xx, 429) retry with exponential
 *     backoff + full jitter;
 *   - permanent failures (other 4xx) are not retried.
 */

import type { PaymentRow } from '../types.ts';

export interface RemoteClientOptions {
  baseUrl: string;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  requestTimeoutMs: number;
}

export type SendResult =
  | { ok: true; remotePaymentId: string; attempts: number }
  | { ok: false; reason: string; attempts: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function backoffDelay(attempt: number, opts: RemoteClientOptions): number {
  const exp = opts.baseDelayMs * 2 ** (attempt - 1);
  const capped = Math.min(exp, opts.maxDelayMs);
  // Full jitter: random in [0, capped] smooths retry storms across the fleet.
  return Math.round(Math.random() * capped);
}

/** Sends one payment to the remote API, retrying transient failures. Never throws. */
export async function sendPayment(payment: PaymentRow, opts: RemoteClientOptions): Promise<SendResult> {
  const url = `${opts.baseUrl}/api/v1/payments`;
  const body = JSON.stringify({
    coffeeType: payment.coffeeType,
    price: Number(payment.price),
    currency: payment.currency,
    loyaltyCardId: payment.loyaltyCardId,
  });
  let lastReason = 'unknown error';

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    if (attempt > 0) await sleep(backoffDelay(attempt, opts));

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Store-Id': payment.storeId,
          'Idempotency-Key': payment.idempotencyKey,
        },
        body,
        signal: AbortSignal.timeout(opts.requestTimeoutMs),
      });

      if (res.status === 200 || res.status === 201) {
        const data = (await res.json()) as { paymentId: string };
        return { ok: true, remotePaymentId: data.paymentId, attempts: attempt + 1 };
      }

      if (isRetryableStatus(res.status)) {
        lastReason = `server returned ${res.status}`;
        continue;
      }

      const text = await res.text().catch(() => '');
      return {
        ok: false,
        attempts: attempt + 1,
        reason: `HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ''}`,
      };
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      lastReason =
        name === 'TimeoutError' || name === 'AbortError'
          ? `request timed out after ${opts.requestTimeoutMs}ms`
          : err instanceof Error
            ? err.message
            : String(err);
    }
  }

  return {
    ok: false,
    attempts: opts.maxRetries + 1,
    reason: `exhausted ${opts.maxRetries} retries last error: ${lastReason}`,
  };
}
