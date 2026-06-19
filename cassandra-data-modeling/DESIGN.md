# StarHarbour: Cassandra Design

From a normalized PostgreSQL schema to a query-first Cassandra schema for
the BeanFlow coffee-shop chain.

## 0. Guiding principle

In Cassandra you **model around queries, not entities**. Every read in the
access-pattern contract (Q1–Q7) must be a **single-partition** lookup, no
joins, no secondary-index scatter/gather. We pay for that by **duplicating
data on write**. The whole design is a trade: more work and more storage at
write time, in exchange for cheap, predictable reads at scale.

Cluster context (from `docker-compose.yml`): 3 nodes, one DC `datacenter1`,
`GossipingPropertyFileSnitch`. Keyspace uses `NetworkTopologyStrategy` with
`datacenter1: 3` --> **RF = 3**. Read/write at `QUORUM` (2 of 3) tolerates one
node down while staying strongly consistent.

---

## 1. Scale assumptions

| Entity | Scale |
|---|---|
| Stores | ~1,500 |
| Active products (SKUs) | ~300 |
| Customers | ~8,000,000 |
| Orders | ~1,200 / store / day |
| Line items | ~3 / order |
| Reviews | long tail; hot drinks --> hundreds of thousands |

Derived figures used below:

- Orders/day (chain) = 1,500 × 1,200 = **1.8M/day**
- Orders/year = 1.8M × 365 ≈ **657M/year**
- Orders/customer/year = 657M / 8M ≈ **~82**

---

## 2. Query --> table --> predicate mapping

| ID | Query | Table | Read predicate | Ordering |
|----|-------|-------|----------------|----------|
| Q1 | Customer order history, newest first | `orders_by_customer` | `WHERE customer_id = ?` | `order_ts DESC` |
| Q2 | Line items for an order | `order_items_by_order` | `WHERE order_id = ?` | by `product_id` |
| Q3 | Customer profile by id | `customers_by_id` | `WHERE customer_id = ?` | — |
| Q4 | Customer profile by email (login) | `customers_by_email` | `WHERE email = ?` | — |
| Q5 | Orders at a store on a day, newest first | `orders_by_store_day` | `WHERE store_id = ? AND order_date = ?` | `order_ts DESC` |
| Q6 | Top-selling products, store × month | `product_sales_by_store_month` | `WHERE store_id = ? AND year_month = ?` (sort top-N client-side) | by `units_sold` (client) |
| Q7 | Reviews for a product, newest first | `reviews_by_product` | `WHERE product_id = ? AND review_month = ?` | `review_ts DESC` |

Every predicate hits a full partition key (plus clustering range where
needed). No `ALLOW FILTERING`, no secondary indexes.

---

## 3. Partition-size analysis

Rule of thumb: keep partitions **well under ~100 MB and ~100,000 rows**.

| Table | Partition key | Rows / partition | # partitions | Bounded? | Notes |
|-------|---------------|------------------|--------------|----------|-------|
| `customers_by_id` | `customer_id` | 1 | ~8M | yes | trivial |
| `customers_by_email` | `email` | 1 | ~8M | yes | trivial |
| `orders_by_customer` | `customer_id` | ~82/yr --> ~800 @10yr | ~8M | yes | grows slowly; bucket by year only if a whale exceeds ~100k |
| `order_items_by_order` | `order_id` | ~3 | ~657M/yr | yes | trivial |
| `orders_by_store_day` | `(store_id, order_date)` | ~1,200 | 1,500 × days | yes | **day bucket** caps it; without it --> unbounded |
| `product_sales_by_store_month` | `(store_id, year_month)` | ≤300 (SKU count) | 1,500 × months | yes | naturally bounded by catalog size |
| `reviews_by_product` | `(product_id, review_month)` | few thousand (hot) | 300 × months | yes | **month bucket** is mandatory; without it a hot drink --> 100k+ rows |

**The two partitions that grow without bound if modeled naïvely and the fix:**

1. **Orders at a store** (Q5). A store does ~1,200 orders/day *forever*. Keyed
   by `store_id` alone the partition is unbounded. **Fix: bucket by day** -->
   `(store_id, order_date)`, exactly one store-day per partition (~1,200 rows).
2. **Reviews for a product** (Q7). A popular drink attracts hundreds of
   thousands of reviews. Keyed by `product_id` alone the partition blows past
   100k rows / 100 MB. **Fix: bucket by month** --> `(product_id, review_month)`.
   Reads walk buckets newest-first.

`orders_by_customer` is *technically* unbounded over an infinite lifetime but
grows ~82 rows/year, so it stays tiny for any realistic horizon. We leave it
un-bucketed and note year-bucketing as a future lever if a power user ever
approaches the limit.

---

## 4. Denormalization: what we duplicate and why

| Duplicated data | Lives in | Why |
|---|---|---|
| Customer profile | `customers_by_id` **and** `customers_by_email` | serve Q3 (by id) and Q4 (by email/login) each as a single-partition read |
| Order summary (status, total, payment, ts) | `orders_by_customer` **and** `orders_by_store_day` | same order read two ways: by customer (Q1) and by store-day (Q5) |
| `product_name` | copied into `order_items_by_order` | render the basket (Q2) without a join to `products` |
| Per-product sales totals | maintained in `product_sales_by_store_month` | precomputed aggregate so Q6 doesn't scan orders |

**Snapshot vs. live copies.** `order_items_by_order.unit_price` and
`product_name` are **point-in-time snapshots**, what the customer actually
bought and paid. A later product rename or price change is **not** propagated
back into historical orders. Live profile fields (loyalty tier/points) *are*
kept in sync across both customer tables (see §6).

### Alternate key (Q4)
We reject a secondary index on `email`, it would scatter/gather across the
ring. Instead we keep a full second copy keyed by `email`. `email` is unique
in the source, so each partition is one row. Login-only data
(`password_hash`) lives in this table because login reads by email.

### Aggregates (Q6)
"Top-selling" requires ordering by a quantity that changes, which Cassandra
cannot do on disk. We **maintain the aggregate on write** with a **counter
table** keyed by `(store_id, year_month)` and clustered by `product_id`. Each
order item does `units_sold += quantity`. A partition holds ≤300 rows (the
SKU catalog), so the app reads them all and sorts client-side for top-N.
Caveat: a counter table may contain *only* counter columns besides the key —
so `product_name` cannot live there; names resolve from the products copy.

### Many-to-many
The relational `product_supplier` join table (and the read-only `suppliers`,
`employees`, `inventory`, `stores` lookups) is **not** in the schema: **none
of Q1–Q7 needs it.** We only build tables for queries in the contract. If a
"suppliers for a product" query were added, it'd become its own table
`suppliers_by_product` keyed by `product_id` never a runtime join.

---

## 5. Write fan-out for a NEW order (with N line items)

Creating one order touches **4 tables** and writes **(2 + 2N) statements**:

| # | Table | Writes | Purpose |
|---|-------|--------|---------|
| 1 | `orders_by_customer` | 1 INSERT | order summary for Q1 |
| 2 | `orders_by_store_day` | 1 INSERT | order summary for Q5 |
| 3 | `order_items_by_order` | N INSERTs | the basket for Q2 |
| 4 | `product_sales_by_store_month` | N counter UPDATEs | `units_sold += qty` (and `revenue_cents`) for Q6 |

The two order-summary copies (1 and 2) can be grouped in a single-partition…
no, they're different partitions, so use a **LOGGED BATCH** only across the
small summary writes if atomicity across the two copies matters; the item
inserts and counter updates are fine as independent writes. Counters
**cannot** be in the same batch as non-counter writes. This is a write-heavy
path ("write-heavy at the register"), which is exactly what Cassandra is good
at, all writes are append-only to different partitions.

---

## 6. Handling updates (which tables to touch)

- **Profile change (phone, loyalty tier/points):** update **both**
  `customers_by_id` and `customers_by_email` (same logical row, two copies).
  Loyalty points change on every order, so this rides the order write path.
- **Email change:** `email` is a partition key, so it can't be "updated" in
  `customers_by_email`, you **DELETE** the old-email row and **INSERT** a new
  one, and update the `email` column in `customers_by_id`.
- **Order status change** (e.g. `PENDING --> COMPLETED`): update **both**
  `orders_by_customer` and `orders_by_store_day`. To address those rows you
  need the full primary keys, `customer_id, order_ts` and
  `store_id, order_date, order_ts` so the app must carry them (they were
  captured when the order was created).
- **Product rename / reprice:** update the live products/menu copy; do **not**
  rewrite historical `order_items_by_order` (snapshots are intentional).
- **New review:** INSERT into `reviews_by_product` at
  `(product_id, current_month)`.

The cost of denormalization is paid here: an update must find and rewrite
*every* copy. That's the deliberate trade for single-partition reads.
