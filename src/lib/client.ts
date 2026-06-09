/**
 * Browser HTTP client for the Cafeteria Pollordo Payments API — a faithful port of the
 * csv-uploader's `src/client.ts`, with the same reliable-delivery semantics:
 *
 *   - Every payment carries an Idempotency-Key, so a retry after a network
 *     timeout never creates a duplicate (the server replays the original and
 *     returns 200 instead of 201).
 *   - Transient failures (network errors, 5xx, 429, request timeout) are
 *     retried with exponential backoff + full jitter.
 *   - Permanent failures (4xx other than 429) are NOT retried.
 *
 * Differences from the Node version: SHA-256 uses the Web Crypto API
 * (`crypto.subtle`) and is therefore async.
 */

import type { ValidPayment } from './validate.ts';

export type SendOutcome =
  | { line: number; status: 'created'; paymentId: string; attempts: number }
  | { line: number; status: 'replayed'; paymentId: string; attempts: number }
  | { line: number; status: 'failed'; attempts: number; reason: string };

export type ClientOptions = {
  baseUrl: string;
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  requestTimeoutMs: number;
  /** Stable identifier for the source file, folded into derived idempotency keys. */
  runScope: string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const toHex = (buf: ArrayBuffer): string =>
  Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

/**
 * Derives a stable Idempotency-Key for a row when the CSV did not supply one.
 *
 * Deterministic: re-running the SAME file produces the SAME keys, so the
 * Central System recognises already-sent payments and replays them rather than
 * creating duplicates — safe to re-run after a partial failure.
 */
export async function idempotencyKeyFor(payment: ValidPayment, runScope: string): Promise<string> {
  if (payment.idempotencyKey) return payment.idempotencyKey;
  const b = payment.body;
  const material = [
    runScope,
    payment.storeId,
    payment.line,
    b.coffeeType,
    b.price,
    b.currency,
    b.loyaltyCardId,
  ].join('|');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  return toHex(digest).slice(0, 32);
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function backoffDelay(attempt: number, opts: ClientOptions): number {
  const exp = opts.baseDelayMs * 2 ** (attempt - 1);
  const capped = Math.min(exp, opts.maxDelayMs);
  // Full jitter: random between 0 and capped, smooths retry storms.
  return Math.round(Math.random() * capped);
}

/** Progress hook so the UI can reflect each attempt/retry in real time. */
export type ProgressFn = (
  line: number,
  event: { phase: 'attempt' | 'retry-wait'; attempt: number; detail?: string },
) => void;

/** Sends one payment, retrying transient failures. Never throws. */
export async function sendPayment(
  payment: ValidPayment,
  opts: ClientOptions,
  onProgress?: ProgressFn,
): Promise<SendOutcome> {
  const url = `${opts.baseUrl.replace(/\/$/, '')}/api/v1/payments`;
  const idempotencyKey = await idempotencyKeyFor(payment, opts.runScope);
  let lastReason = 'unknown error';

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    if (attempt > 0) {
      const wait = backoffDelay(attempt, opts);
      onProgress?.(payment.line, { phase: 'retry-wait', attempt, detail: `${wait}ms` });
      await sleep(wait);
    }
    onProgress?.(payment.line, { phase: 'attempt', attempt: attempt + 1 });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.requestTimeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Store-Id': payment.storeId,
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payment.body),
        signal: controller.signal,
      });

      if (res.status === 201 || res.status === 200) {
        const data = (await res.json()) as { paymentId: string };
        return {
          line: payment.line,
          status: res.status === 201 ? 'created' : 'replayed',
          paymentId: data.paymentId,
          attempts: attempt + 1,
        };
      }

      if (isRetryableStatus(res.status)) {
        lastReason = `server returned ${res.status}`;
        continue;
      }

      const text = await res.text().catch(() => '');
      return {
        line: payment.line,
        status: 'failed',
        attempts: attempt + 1,
        reason: `HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ''}`,
      };
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      const msg = err instanceof Error ? err.message : String(err);
      lastReason = name === 'AbortError' ? `request timed out after ${opts.requestTimeoutMs}ms` : msg;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    line: payment.line,
    status: 'failed',
    attempts: opts.maxRetries + 1,
    reason: `exhausted ${opts.maxRetries} retries — last error: ${lastReason}`,
  };
}

/** Runs async tasks over a list with a fixed concurrency ceiling. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}
