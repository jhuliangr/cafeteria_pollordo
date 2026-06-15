# Design notes

GFS **architectural skeleton**: a small piece of metadata that tells you *where* the real data lives, the real data **sharded across many servers**, and the heavy work happening **off the request path**. Below is each GFS idea and how it shows up here.

## 1. Control plane vs. data plane: Master holds metadata, not data

GFS keeps a **single master** that stores only the namespace and the file -> chunk
mapping; the multi-GB chunk data lives on **chunkservers**. The master must
never become a bottleneck, so a client asks it *where* a chunk is and then talks
to the chunkserver directly.

**Here:**
- The **coordinator DB** (`bulk_requests`) is the master, it stores only the
  request id, its payment count and rolled-up status. It never holds a payment.
- The **shard DBs** (`payments`) are the chunkservers, they hold the actual
  rows, partitioned across instances.
- `POST /requests` returns a **request id** immediately (the metadata handle),
  exactly like the master handing back a chunk handle; the bulk payment data is
  written to the shards, not kept in the coordinator.

This is also the same control/data split as homework 2's **redirect load
balancer**: that balancer answers with a `Location` (metadata) and the client
fetches the body straight from the instance (data). Same GFS principle, twice.

## 2. Sharding = chunk placement by a computed index

GFS turns a (file, offset) into a chunk index with simple arithmetic; the data
is distributed deterministically, no central lookup per byte.

**Here:** `shardIndexFor(key) = fnv1a(key) % shardCount`
([sharding.ts](src/db/sharding.ts)) is that placement function. The shard
count is **static** (`SHARD_DSNS`), so any client/worker can compute a payment's
location without consulting the coordinator, just like GFS clients compute a
chunk index locally. We shard by **idempotency key** so the placement doubles as
a global dedup boundary.

A single bulk request's payments therefore **spread across all shards**, and
reading its status is a **scatter-gather** over every shard
([`statusCounts`](src/db/shards.ts)) the multi-chunk analog of a GFS read that
spans chunks.

## 3. Asynchronous, relaxed-consistency processing

GFS does not give clients strict synchronous guarantees. A mutation returns once
data is durably staged; replication and cleanup proceed in the background, and
the consistency model is *eventually* defined.

**Here:** the request path is synchronous only up to *"the payments are safely
in the shards"*; it then returns `202` + an id. The **worker**
([worker.ts](src/worker.ts)) performs the remote calls asynchronously, and a
request's status converges to `DONE` over time. `GET /requests/:id` reflects
whatever is currently true, an eventually-consistent, scatter-gathered view,
not a synchronous transaction across shards.

## 4. At-least-once + dedup via a unique id

This is the single strongest tie-in, and it connects all three homeworks. GFS's
record-append is *at-least-once*; correctness comes from clients carrying a
**unique id** to filter duplicates.

**Here:** every payment carries an **idempotency key**. The
worker may retry the same payment after a timeout (at-least-once), but:
- the **remote** Payments service dedups on `Store-Id × Idempotency-Key`
  (replays instead of double-charging), and
- **our** shards enforce `UNIQUE(idempotency_key)`, and because the key is also
  the **shard key**, identical payments always collide on the *same* shard, so
  a local unique constraint becomes a *global* guarantee with no cross-shard
  coordination.

## 5. Health monitoring and fast recovery

GFS monitors chunkservers with heartbeats and is built to crash and recover
without special-casing shutdown.

**Here:**
- `GET /healthz` pings the coordinator and every shard, the heartbeat/topology
  view.
- The worker claims work with `UPDATE … FOR UPDATE SKIP LOCKED`, marking rows
  `PROCESSING`; on startup it **reclaims** any `PROCESSING` row left stale by a
  crash mid-batch ([`reclaimStale`](src/db/shards.ts)) and reprocesses it. That
  is GFS "fast recovery": no clean-shutdown requirement, just reclaim and retry,
  made safe by the idempotency.