#!/usr/bin/env bash
# End-to-end demo: submit a bulk request, then poll its status by id until done.
# Requires the service running (npm start), the DBs up (npm run db:up + migrate),
# and the remote Payments service reachable at REMOTE_PAYMENTS_URL.
#
#   ./scripts/demo.sh            # against http://localhost:8090
#   BASE=http://localhost:8090 ./scripts/demo.sh

set -euo pipefail
BASE=${BASE:-http://localhost:8090}

echo "== submitting bulk request =="
RESP=$(curl -s -X POST "$BASE/requests" -H 'Content-Type: application/json' -d '{
  "payments": [
    {"storeId":"store-london-01","coffeeType":"LATTE","price":"3.50","currency":"EUR","loyaltyCardId":"card-1"},
    {"storeId":"store-london-01","coffeeType":"ESPRESSO","price":"2.10","currency":"EUR","loyaltyCardId":"card-2"},
    {"storeId":"store-paris-07","coffeeType":"MOCHA","price":"4.20","currency":"EUR","loyaltyCardId":"card-3"},
    {"storeId":"store-paris-07","coffeeType":"COLD_BREW","price":"3.80","currency":"USD","loyaltyCardId":"card-4"},
    {"storeId":"store-berlin-02","coffeeType":"CAPPUCCINO","price":"3.00","currency":"EUR","loyaltyCardId":"card-5"}
  ]
}')
echo "$RESP"
ID=$(printf '%s' "$RESP" | python3 -c "import sys,json; print(json.load(sys.stdin)['requestId'])")
echo "requestId = $ID"

echo "== polling status =="
for _ in $(seq 1 30); do
  S=$(curl -s "$BASE/requests/$ID")
  STATUS=$(printf '%s' "$S" | python3 -c "import sys,json; print(json.load(sys.stdin)['status'])")
  echo "  $S"
  [ "$STATUS" = "DONE" ] || [ "$STATUS" = "DONE_WITH_FAILURES" ] && break
  sleep 1
done

echo "== final (with payment rows + their shard) =="
curl -s "$BASE/requests/$ID?details=1"
echo
