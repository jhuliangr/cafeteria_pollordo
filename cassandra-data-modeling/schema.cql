-- =====================================================================
-- StarHarbour / BeanFlow                               Cassandra schema
-- =====================================================================
-- One table per application access pattern.
-- Cassandra is modeled around QUERIES, not entities: we duplicate data
-- on write so every read is a single-partition lookup with no joins.
--
-- Cluster: 3 nodes, single DC "datacenter1" (GossipingPropertyFileSnitch).
-- RF = 3 --> every row lives on all 3 nodes; survives 1 node down at
-- QUORUM (2 of 3) and reads stay available with 1 node lost.
-- =====================================================================

CREATE KEYSPACE IF NOT EXISTS starharbour
  WITH replication = {
    'class': 'NetworkTopologyStrategy',
    'datacenter1': 3
  }
  AND durable_writes = true;

USE starharbour;


-- ---------------------------------------------------------------------
-- Q3 Look up a customer profile by customer_id.
-- ---------------------------------------------------------------------
-- Partition: 1 customer = 1 partition = 1 row. ~8M partitions. Tiny.

CREATE TABLE IF NOT EXISTS customers_by_id (
    customer_id    uuid PRIMARY KEY,
    full_name      text,
    email          text,
    phone          text,
    signup_date    date,
    loyalty_tier   text,
    loyalty_points int
);


-- ---------------------------------------------------------------------
-- Q4 Look up a customer profile by email (used at login).
-- ---------------------------------------------------------------------
-- ALTERNATE-KEY decision: instead of a secondary index on email, we keep 
-- a SECOND copy of the profile keyed by email. email is UNIQUE in the 
-- source, so 1 row each. password_hash lives here because login reads by 
-- email.

CREATE TABLE IF NOT EXISTS customers_by_email (
    email          text PRIMARY KEY,
    customer_id    uuid,
    full_name      text,
    phone          text,
    signup_date    date,
    loyalty_tier   text,
    loyalty_points int,
    password_hash  text
);


-- ---------------------------------------------------------------------
-- Q1 A customer's order history, most recent order first.
-- ---------------------------------------------------------------------
-- Partition: customer_id. Clustering by order_ts DESC => newest first.
-- Row is a denormalized ORDER SUMMARY.
-- Size: ~657M orders/yr / 8M customers ~= 82 orders/customer/yr.
--       Even at 10 yrs ~= 800 rows/partition. Well under 100k. No bucket.

CREATE TABLE IF NOT EXISTS orders_by_customer (
    customer_id    uuid,
    order_ts       timestamp,
    order_id       uuid,
    store_id       uuid,
    status         text,
    total_amount   decimal,
    payment_method text,
    PRIMARY KEY ((customer_id), order_ts, order_id)
) WITH CLUSTERING ORDER BY (order_ts DESC, order_id ASC);


-- ---------------------------------------------------------------------
-- Q2 All line items for a given order.
-- ---------------------------------------------------------------------
-- Partition: order_id. ~3 rows/partition. product_name is denormalized
-- so the basket renders without touching a products table. unit_price is
-- the PRICE AT PURCHASE TIME (point-in-time snapshot, never back-updated).

CREATE TABLE IF NOT EXISTS order_items_by_order (
    order_id     uuid,
    product_id   uuid,
    product_name text,        -- denormalized snapshot
    quantity     int,
    unit_price   decimal,     -- price paid, frozen at order time
    PRIMARY KEY ((order_id), product_id)
);


-- ---------------------------------------------------------------------
-- Q5 All orders at a given store on a given day, newest first.
-- ---------------------------------------------------------------------
-- BUCKETING: partition = (store_id, order_date). Without the day in the
-- key, a store's partition would grow ~1,200 rows/day forever (unbounded).
-- With the day bucket: exactly 1 store-day = ~1,200 rows. Bounded.
-- To page across days the app iterates explicit (store_id, order_date) keys.

CREATE TABLE IF NOT EXISTS orders_by_store_day (
    store_id       uuid,
    order_date     date,         -- bucket
    order_ts       timestamp,
    order_id       uuid,
    customer_id    uuid,
    employee_id    uuid,
    status         text,
    total_amount   decimal,
    payment_method text,
    PRIMARY KEY ((store_id, order_date), order_ts, order_id)
) WITH CLUSTERING ORDER BY (order_ts DESC, order_id ASC);


-- ---------------------------------------------------------------------
-- Q6 — Top-selling products for a store in a given month.
-- ---------------------------------------------------------------------
-- AGGREGATE decision: Cassandra cannot ORDER BY a value that changes, so
-- we MAINTAIN the aggregate on write with a COUNTER table. Each order item
-- does units_sold += quantity for its (store, month, product).
-- Partition = (store_id, year_month) holds at most ~300 rows (the SKU
-- catalog). The app reads the <=300 rows and sorts client-side for top-N.
-- NOTE: a counter table may hold ONLY counter columns besides the key,
-- so product_name is NOT stored here; resolve names via the products copy.

CREATE TABLE IF NOT EXISTS product_sales_by_store_month (
    store_id     uuid,
    year_month   text,        -- 'YYYY-MM' bucket
    product_id   uuid,
    units_sold   counter,
    revenue_cents counter,    -- optional: top-by-revenue (cents, integer)
    PRIMARY KEY ((store_id, year_month), product_id)
);


-- ---------------------------------------------------------------------
-- Q7 All reviews for a product, newest first.
-- ---------------------------------------------------------------------
-- BUCKETING (mandatory here): a popular drink attracts hundreds of
-- thousands of reviews. Keyed by product_id alone the partition is
-- UNBOUNDED and would blow past 100k rows / 100 MB. We bucket by month:
-- partition = (product_id, review_month). A hot product yields a few
-- thousand reviews/month --> bounded. "Newest first" reads the current
-- month bucket, then the previous bucket, etc.

CREATE TABLE IF NOT EXISTS reviews_by_product (
    product_id   uuid,
    review_month text,        -- 'YYYY-MM' bucket
    review_ts    timestamp,
    review_id    uuid,
    customer_id  uuid,
    rating       int,
    comment      text,
    PRIMARY KEY ((product_id, review_month), review_ts, review_id)
) WITH CLUSTERING ORDER BY (review_ts DESC, review_id ASC);
