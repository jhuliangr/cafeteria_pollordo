# StarHarbour: Cassandra Data Modeling

Query-first redesign of a normalized coffee-shop schema for Apache Cassandra.

## Files
- `docker-compose.yml`: 3-node Cassandra 5.0 cluster (RF=3, DC `datacenter1`).
- `schema.cql`: `CREATE KEYSPACE` + one table per access pattern (Q1–Q7).
- `DESIGN.md`: design rationale: query→predicate map, partition-size
  analysis, denormalization, alternate key / aggregates / many-to-many,
  write fan-out, and update strategy.

## Run it

```bash
# 1. Start the 3-node cluster (nodes boot sequentially; ~2-4 min to all-UN)
docker compose up -d

# 2. Wait until all three nodes are UN (Up/Normal)
docker exec cassandra-1 nodetool status

# 3. Load the schema
docker exec -i cassandra-1 cqlsh < schema.cql

# 4. Verify
docker exec cassandra-1 cqlsh -e "USE starharbour; DESCRIBE TABLES;"
```

## Quick smoke test

```sql
USE starharbour;

INSERT INTO customers_by_id (customer_id, full_name, email, loyalty_tier, loyalty_points)
  VALUES (uuid(), 'Ada Lovelace', 'ada@beanflow.io', 'GOLD', 120);

-- counter update (note: counters use UPDATE, never INSERT)
UPDATE product_sales_by_store_month
  SET units_sold = units_sold + 3
  WHERE store_id = 11111111-1111-1111-1111-111111111111
    AND year_month = '2026-06'
    AND product_id = 22222222-2222-2222-2222-222222222222;
```

## Teardown
```bash
docker compose down -v   # -v also removes the data volumes
```
