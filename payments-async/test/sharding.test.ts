/**
 * Unit tests for the sharding/placement logic, pure functions, no DB needed.
 * Run with `npm test` (node --test).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fnv1a, groupByShard, shardIndexFor } from '../src/db/sharding.ts';

test('shardIndexFor is deterministic: same key always maps to the same shard', () => {
  for (const key of ['abc', 'store-london-01|LATTE', 'x'.repeat(64)]) {
    assert.equal(shardIndexFor(key, 4), shardIndexFor(key, 4));
  }
});

test('shardIndexFor always returns an index within range', () => {
  for (let n = 1; n <= 8; n++) {
    for (const key of ['a', 'bb', 'ccc', 'payment-123', 'EUR|3.50']) {
      const idx = shardIndexFor(key, n);
      assert.ok(idx >= 0 && idx < n, `index ${idx} out of range for ${n} shards`);
    }
  }
});

test('keys spread across shards reasonably evenly', () => {
  const shardCount = 4;
  const counts = new Array(shardCount).fill(0);
  for (let i = 0; i < 10_000; i++) counts[shardIndexFor(`key-${i}`, shardCount)]++;
  const expected = 10_000 / shardCount;
  for (const c of counts) {
    // within 20% of a perfectly even split, generous but catches a broken hash
    assert.ok(Math.abs(c - expected) < expected * 0.2, `uneven distribution: ${counts.join(',')}`);
  }
});

test('groupByShard partitions every item exactly once', () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ key: `id-${i}` }));
  const buckets = groupByShard(items, 3, (it) => it.key);
  assert.equal(buckets.length, 3);
  assert.equal(buckets.flat().length, items.length);
  // each item lands in the bucket its key hashes to
  for (let b = 0; b < buckets.length; b++) {
    for (const it of buckets[b]) assert.equal(shardIndexFor(it.key, 3), b);
  }
});

test('fnv1a returns an unsigned 32-bit integer', () => {
  const h = fnv1a('hello world');
  assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff);
});
