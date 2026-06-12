/**
 * Instance-selection algorithms. A Picker receives the incoming request and
 * the current healthy candidates and returns the chosen instance — it holds
 * no knowledge of HTTP responses or the registry itself.
 */

import type { IncomingMessage } from 'node:http';
import type { Instance, Strategy } from './types.ts';

export type Picker = (req: IncomingMessage, healthy: Instance[]) => Instance;

/** FNV-1a 32-bit — small, fast, good enough to spread keys evenly. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Rendezvous (highest-random-weight) hashing: for a given key, every instance
 * gets a deterministic score and the highest wins. Unlike `hash % n`, removing
 * one instance only remaps the keys that were on it — the rest stay put.
 */
function rendezvousPick(key: string, candidates: Instance[]): Instance {
  let best = candidates[0];
  let bestScore = -1;
  for (const instance of candidates) {
    const score = fnv1a(`${key}|${instance.url}`);
    if (score > bestScore) {
      bestScore = score;
      best = instance;
    }
  }
  return best;
}

export function createPicker(strategy: Strategy): Picker {
  let roundRobinCounter = 0;
  const roundRobin: Picker = (_req, healthy) => healthy[roundRobinCounter++ % healthy.length];

  switch (strategy) {
    case 'random':
      return (_req, healthy) => healthy[Math.floor(Math.random() * healthy.length)];
    case 'sticky':
      // The Payments service stores idempotency keys in per-instance memory,
      // so all requests of one store must land on the same instance for
      // replay-instead-of-duplicate to keep working. Different stores still
      // spread across instances, which is where the balancing comes from.
      return (req, healthy) => {
        const key = req.headers['store-id'];
        if (typeof key === 'string' && key) return rendezvousPick(key, healthy);
        // No Store-Id (e.g. GET /api/v1/payments/{id}) -> fall back to RR.
        return roundRobin(req, healthy);
      };
    case 'round-robin':
      return roundRobin;
  }
}
