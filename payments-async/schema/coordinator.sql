-- Coordinator schema the "GFS master" metadata. Holds only bookkeeping for
-- each bulk request; the payment rows themselves live on the shards.

CREATE TABLE IF NOT EXISTS bulk_requests (
  id              UUID PRIMARY KEY,
  status          TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | PROCESSING | DONE | DONE_WITH_FAILURES
  total_payments  INTEGER NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
