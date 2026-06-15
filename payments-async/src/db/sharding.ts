/**
 * The placement function our analog of GFS computing a chunk index from a
 * file offset. Given a key and the (static) shard count, it deterministically
 * picks the shard that owns that key.
 *
 * We shard by idempotency key, not by payment id, on purpose: the same logical
 * payment always lands on the same shard, so each shard's local UNIQUE
 * constraint on idempotency_key becomes a *global* deduplication guarantee
 * (re-submitting a bulk request replays instead of duplicating exactly the
 * at-least-once + dedup semantics GFS uses for record append).
 */

/** FNV-1a 32-bit small, fast, evenly distributes string keys. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Returns the shard index in [0, shardCount) that owns `key`. */
export function shardIndexFor(key: string, shardCount: number): number {
  if (shardCount < 1) throw new Error('shardCount must be >= 1');
  return fnv1a(key) % shardCount;
}

/** Groups items by their owning shard index. */
export function groupByShard<T>(
  items: T[],
  shardCount: number,
  keyOf: (item: T) => string,
): T[][] {
  const buckets: T[][] = Array.from({ length: shardCount }, () => []);
  for (const item of items) {
    buckets[shardIndexFor(keyOf(item), shardCount)].push(item);
  }
  return buckets;
}
