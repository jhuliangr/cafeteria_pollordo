#!/usr/bin/env bash
#
# demo.sh <happy|f1|f2|f3-accept|f3-timeout|f4|f5|f6> — drive one graded
# scenario end-to-end. Prerequisites (each in its own terminal):
#
#   1) temporal server start-dev          # engine + Web UI :8233
#   2) npm run worker                      # the workflow worker
#   3) ./scripts/payments-up.sh           # hw1 Payments API + Toxiproxy
#
# This script then places the order and sends the right signals/toxics.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

TOXI=http://localhost:8474/proxies/payments
CLI() { npx --no-install ts-node src/client.ts "$@"; }
step() { printf '\n\033[1;33m-- %s\033[0m\n' "$*"; }
pause() { sleep "${1:-2}"; }

scenario="${1:-happy}"
ID="order-${scenario}-$(date +%s)"

add_latency()    { curl -s -X POST "$TOXI/toxics" -d '{"name":"lat","type":"latency","stream":"downstream","attributes":{"latency":8000}}' >/dev/null; }
remove_latency() { curl -s -X DELETE "$TOXI/toxics/lat" >/dev/null; }
count_payments() { curl -s "http://localhost:8080/api/v1/payments?storeId=store-london-01" | grep -o '"paymentId"' | wc -l | tr -d ' '; }

case "$scenario" in
  happy)
    step "Place happy order"; CLI start --scenario happy --id "$ID"
    pause 3; step "Barista starts + makes all 3 drinks"; CLI barista-start "$ID"; CLI ready "$ID" 3
    pause 2; step "Customer collects"; CLI collect "$ID"
    pause 2; step "Final result (expect COMPLETED + loyalty)"; CLI result "$ID"
    ;;

  f1) # Payment times out repeatedly, then succeeds; exactly one charge.
    before=$(count_payments)
    step "Inject 8s response latency (> 5s activity timeout) -> payment retries"; add_latency
    step "Place order"; CLI start --scenario f1 --id "$ID"
    step "Let a few payment attempts time out (~14s)..."; pause 14
    step "Recover: remove latency -> next retry succeeds (idempotent replay)"; remove_latency
    pause 6; step "Barista makes drinks + collect"; CLI barista-start "$ID"; CLI ready "$ID" 3; pause 1; CLI collect "$ID"
    pause 2; step "Result (expect COMPLETED, payments.replayed=true)"; CLI result "$ID"
    after=$(count_payments)
    step "Payment records before=$before after=$after  (delta MUST equal 2 — exactly one charge per line)"
    ;;

  f2) # Permanently declined.
    step "Place order with declinePayment=true"; CLI start --scenario f2 --id "$ID"
    pause 4; step "Result (expect FAILED, inventory released, no loyalty, refunded=false)"; CLI result "$ID"
    ;;

  f3-accept) # Out of stock -> substitution accepted.
    step "Place order (COLD_BREW out of stock, offer AMERICANO)"; CLI start --scenario f3 --id "$ID"
    pause 3; step "Live state (expect AWAITING_SUBSTITUTION)"; CLI status "$ID" | grep -E '"status"|substitutionOffered' || true
    step "Customer ACCEPTS substitution"; CLI substitute "$ID" accept
    pause 3; step "Barista makes drinks + collect"; CLI barista-start "$ID"; CLI ready "$ID" 3; pause 1; CLI collect "$ID"
    pause 2; step "Result (expect COMPLETED)"; CLI result "$ID"
    ;;

  f3-timeout) # Out of stock -> no response within deadline -> cancel + refund.
    step "Place order (COLD_BREW out of stock, 20s substitution deadline)"; CLI start --scenario f3 --id "$ID"
    step "Customer never answers; wait out the deadline (~22s)..."; pause 22
    step "Result (expect CANCELLED — release + refund-if-any)"; CLI result "$ID"
    ;;

  f4) # Cancel before drinks are made.
    step "Place + pay order"; CLI start --scenario f4 --id "$ID"
    pause 5; step "Live state (expect IN_PREPARATION, paid)"; CLI status "$ID" | grep -E '"status"|"payments"' || true
    step "Customer CANCELS before drinks made"; CLI cancel "$ID" "changed my mind"
    pause 3; step "Result (expect CANCELLED, refunded=true)"; CLI result "$ID"
    ;;

  f5) # Never collected.
    step "Place order (12s pickup window)"; CLI start --scenario f5 --id "$ID"
    pause 5; step "Barista makes drinks (ready for pickup)"; CLI barista-start "$ID"; CLI ready "$ID" 3
    step "Customer never shows; wait out the pickup window (~14s)..."; pause 14
    step "Result (expect ABANDONED, no refund — waste policy)"; CLI result "$ID"
    ;;

  f6) # Worker crash mid-order — manual step.
    step "Place + pay order, then KILL the worker before collecting"; CLI start --scenario happy --id "$ID"
    pause 5; CLI barista-start "$ID"; CLI ready "$ID" 3
    cat <<EOF

   >>> NOW: go to the worker terminal and Ctrl-C it (simulate crash). <<<
   >>> Then restart it:  npm run worker                              <<<
   The workflow history is durable server-side, so on restart it resumes
   exactly where it was — no double charge, no lost state.
   When the worker is back, finish with:
       npx ts-node src/client.ts collect "$ID"
       npx ts-node src/client.ts result  "$ID"
EOF
    ;;

  *) echo "unknown scenario '$scenario'"; exit 1 ;;
esac
