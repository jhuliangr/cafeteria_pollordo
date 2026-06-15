-- Shard schema applied identically to every shard DB. Each shard holds a
-- disjoint subset of the payments, selected by the sharding function
-- (hash(idempotency_key) % shardCount). Because the same idempotency_key always
-- routes to the same shard, the UNIQUE constraint below is a *global* dedup
-- guarantee even though it is enforced locally per shard.

CREATE TABLE IF NOT EXISTS payments (
  id                UUID PRIMARY KEY,
  request_id        UUID NOT NULL,
  idempotency_key   TEXT NOT NULL UNIQUE,
  store_id          TEXT NOT NULL,
  coffee_type       TEXT NOT NULL,
  price             NUMERIC(12,2) NOT NULL,
  currency          CHAR(3) NOT NULL,
  loyalty_card_id   TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | PROCESSING | DONE | FAILED
  attempts          INTEGER NOT NULL DEFAULT 0,
  remote_payment_id TEXT,
  last_error        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payments_request_idx ON payments (request_id);
CREATE INDEX IF NOT EXISTS payments_status_idx  ON payments (status);
