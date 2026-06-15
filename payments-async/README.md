# payments-async

Converts homework 1's **synchronous** payment sending into an **asynchronous**
pipeline backed by a **sharded relational database**:

1. A bulk request is `POST`ed -> every payment is stored in Postgres and a
   **request id is returned immediately** (no remote calls on the request path).
2. The client **polls status by that id**.
3. A background **worker** sends each payment to the remote Payments service
   (`harbour-cloud-26`, or the homework-2 load balancer) and flips it to `DONE`;
   when all of a request's payments settle, the request becomes `DONE`.

The `payments` table is **sharded across more than one Postgres instance**; the
shard count is statically configured. Design rationale and the mapping to the
**Google File System** paper are in [DESIGN.md](DESIGN.md).

## Architecture

```
            POST /requests                 GET /requests/:id
client --------------------> payments-async <------------------- client
                              │   (HTTP API + async worker)
              request meta    │                 │  payment rows (sharded)
                     ----------                 --------------------
                     |                                   |         |
                     \/                                  \/        \/
              coordinator DB                          shard0 DB  shard1 DB
              (bulk_requests)                          (payments) (payments)
                "GFS master"                          "chunkservers"
                                          worker ---> remote Payments API
```

- **Coordinator DB** holds only request metadata (`bulk_requests`) the GFS
  *master* / namespace.
- **Shard DBs** hold the payment rows, partitioned by
  `hash(idempotencyKey) % shardCount`, the GFS *chunkservers*.
- One bulk request's payments are spread across **all** shards, so reading its
  status is a **scatter-gather** across shards.

## Run

```bash
# 0. one-time
cp .env.example .env
npm install

# 1. start the DB cluster (coordinator + 2 shards) and create the tables
npm run db:up          # docker compose up -d
npm run migrate

# 2. start the remote Payments service (homework 1's server), e.g.
#    cd ../../harbour-cloud-26 && ./gradlew bootRun        # :8080
#    (or run it behind the homework-2 load balancer and set REMOTE_PAYMENTS_URL=http://localhost:8000)

# 3. start this service (TypeScript run natively by Node ≥ 22.18, no build step)
npm start              # http://localhost:8090

# 4. end-to-end demo: submit a batch, poll until DONE
./scripts/demo.sh
```

## API

| Method & path | Body / query | Response |
|---|---|---|
| `POST /requests` | `{"payments":[{storeId,coffeeType,price,currency,loyaltyCardId,idempotencyKey?}, …]}` | `202 {requestId, accepted, rejected[]}` |
| `GET /requests/:id` | `?details=1` to include payment rows | `200` status view, or `404` |
| `GET /healthz` | - | `200/503` topology + per-DB liveness |

Status view: `{requestId, status, total, counts:{PENDING,PROCESSING,DONE,FAILED}}`.
Request `status` ∈ `PENDING | PROCESSING | DONE | DONE_WITH_FAILURES`.

```bash
curl -X POST http://localhost:8090/requests -H 'Content-Type: application/json' \
  -d '{"payments":[{"storeId":"s1","coffeeType":"LATTE","price":"3.50","currency":"EUR","loyaltyCardId":"c1"}]}'
# -> {"requestId":"…","accepted":1,"rejected":[]}
curl http://localhost:8090/requests/<id>
```

## Sharding configuration (static)

The number of shards = the number of DSNs in `SHARD_DSNS` (order = shard index):

```
SHARD_DSNS=postgres://…/shard0,postgres://…/shard1,postgres://…/shard2
```

To change it: add/remove a shard service in [docker-compose.yml](docker-compose.yml),
update `SHARD_DSNS` to match, then `npm run migrate`. There is **no resharding** —
changing the count re-routes keys, so do it only on an empty cluster (per the
homework: resharding is out of scope).

Why shard by **idempotency key**: the same logical payment always routes to the
same shard, so each shard's local `UNIQUE(idempotency_key)` is a *global* dedup
guarantee, and re-submitting a batch never double-charges.

## Code layout (separation of concerns)

```
src/
    config.ts         # env → typed config (only reader of process.env)
    types.ts          # shared domain types
    ids.ts            # request/payment ids + deterministic idempotency keys
    validate.ts       # payment validation (HW1 rules, server-side)
    status.ts         # per-payment counts → request status
    concurrency.ts    # bounded-concurrency map (HW1 port)
    service.ts        # use cases: submitBulk / getStatus (HTTP-independent)
    worker.ts         # async processor: claim → send remote → mark done
    remote/
        paymentsClient.ts   # reliable send to remote API (idempotency + backoff)
    db/
        pools.ts      # connection pools: coordinator + shards (topology)
        sharding.ts   # placement function (hash → shard) + tests
        migrate.ts    # apply schema to every DB
        coordinator.ts# bulk_requests store ("master" metadata)
        shards.ts     # payment writes (routed) + scatter-gather reads
    http/
        server.ts    # thin HTTP layer
    main.ts               # composition root
```

## Tests & type-check

```bash
npm run typecheck     # tsc, strict
npm test              # node --test sharding/placement unit tests (no DB needed)
```

> **Verification note:** the placement logic is unit-tested and the whole
> service type-checks and boots (it loads every module and fails only at the
> Postgres connection if the DBs aren't up). The full DB-backed flow needs
> Docker/Postgres, which wasn't available in the authoring environment run
> steps 1–4 above to exercise it end-to-end.
