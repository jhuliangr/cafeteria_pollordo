# StarHarbour Order-Ahead — Durable Workflow (Temporal + TypeScript)

One **Temporal workflow instance** orchestrates a coffee order from *placed* to
*collected* (or *abandoned*) — across payment, inventory, a human barista, push
notifications and timers — and survives worker restarts and partial failures
without losing state or double-charging.

- Engine: **Temporal** (TypeScript SDK). See [`REPORT.md`](./REPORT.md) for the
  why, the determinism rules, and the compensation policy.
- State machine: [`STATE_DIAGRAM.md`](./STATE_DIAGRAM.md).
- Payments: the activity calls the **hw1 Payments API** (`../harbour-cloud-26`)
  with an `Idempotency-Key`, through **Toxiproxy** so we can inject real
  timeouts for F1.

```
src/shared.ts      types + signal/query definitions + price list + constants
src/activities.ts  side effects: validate, reserve/release, pay/refund, notify, loyalty, escalate
src/workflows.ts   the durable orchestration (the graded core)
src/worker.ts      hosts workflow + activities, polls the task queue
src/client.ts      CLI: place order, send signals, query state
scripts/           payments-up.sh + demo.sh
```

## Map: assignment → code

| Assignment step / event | Where |
|---|---|
| Validate & price | `activities.validateAndPrice` |
| Reserve / release inventory | `activities.reserveInventory` / `releaseInventory` |
| Take payment (idempotent) | `activities.takePayment` → hw1 `POST /api/v1/payments` |
| Hand to barista | `activities.handToBarista` |
| Notify customer | `activities.notifyCustomer` |
| Loyalty accrual | `activities.accrueLoyalty` |
| Barista ready / pickup / cancel / substitution (signals) | `shared.ts` defineSignal + `workflows.ts` setHandler |
| Substitution deadline / brew-SLA / pickup-expiry (timers) | `condition(pred, timeoutMs)` in `workflows.ts` |
| Live state (query) | `getStateQuery` |

---

## Prerequisites

- **Node 18+** (tested on 24).
- **Temporal CLI** (bundles a dev server + Web UI). Install:
  ```bash
  curl -sSf https://temporal.download/cli.sh | sh
  export PATH="$PATH:$HOME/.temporalio/bin"
  ```
- For payment scenarios (happy, F1, F4, F5, F3-accept): the **hw1 Payments API**
  in `../harbour-cloud-26` (needs Java 25) and the **Toxiproxy** binaries in
  `../toxiproxy-bin/`. `scripts/payments-up.sh` starts both — no Docker needed.
  (F2 and F3-timeout never reach the network, so they run without it.)

```bash
npm install
```

## Run it — 3 terminals

```bash
# Terminal 1 — the engine + Web UI on http://localhost:8233
temporal server start-dev

# Terminal 2 — the workflow worker (points at Toxiproxy :9091 by default)
npm run worker

# Terminal 3 — the hw1 Payments API (:8080) behind Toxiproxy (:9091, mgmt :8474)
./scripts/payments-up.sh
```

Then drive scenarios from a 4th terminal with `scripts/demo.sh`.

## Demo scenarios

Each is one command; it places the order and sends the right signals/toxics.

```bash
./scripts/demo.sh happy        # placed → paid → made → collected → loyalty → COMPLETED
./scripts/demo.sh f1           # F1: payment times out repeatedly then succeeds; exactly one charge
./scripts/demo.sh f2           # F2: payment permanently declined → inventory released, FAILED, no loyalty
./scripts/demo.sh f3-accept    # F3: out of stock → substitution accepted → COMPLETED
./scripts/demo.sh f3-timeout   # F3: out of stock → no answer before deadline → CANCELLED (+refund if any)
./scripts/demo.sh f4           # F4: cancel before drinks made → refund + release → CANCELLED
./scripts/demo.sh f5           # F5: never collected → pickup timer → ABANDONED (waste policy, no refund)
./scripts/demo.sh f6           # F6: worker crash mid-order → restart → resumes, no double charge
```

### Expected results (verified)

| Scenario | Terminal state | Key check |
|---|---|---|
| happy | `COMPLETED` | 2 charges, loyalty accrued |
| F1 | `COMPLETED` | `payments[].replayed = true`; payment count delta = **2** (one per line) |
| F2 | `FAILED` | `COMPENSATE releaseInventory`, no loyalty, `refunded=false` |
| F3-accept | `COMPLETED` | history shows `substituted COLD_BREW -> AMERICANO` |
| F3-timeout | `CANCELLED` | `no substitution response within deadline` |
| F4 | `CANCELLED` | `COMPENSATE refundPayment` + `releaseInventory`, `refunded=true` |
| F5 | `ABANDONED` | `pickup window expired`, `refunded=false` |
| F6 | `COMPLETED` | payment count unchanged across the crash (no double charge) |

### Driving the workflow by hand

```bash
npx ts-node src/client.ts start --scenario happy --id my-order
npx ts-node src/client.ts status        my-order   # query live state
npx ts-node src/client.ts barista-start my-order
npx ts-node src/client.ts ready         my-order 3 # mark 3 drinks ready
npx ts-node src/client.ts collect       my-order
npx ts-node src/client.ts cancel        my-order "reason"
npx ts-node src/client.ts substitute    my-order accept   # or decline
npx ts-node src/client.ts result        my-order
```

Open the **Web UI at http://localhost:8233** to watch each order's event history,
pending timers and signals in real time.

## Notes / honest caveats

- Demo timers are shortened (substitution 20s, brew-SLA 20s, pickup 12–20s) so a
  run takes seconds, not 30+ minutes. Production defaults live in
  `DEFAULT_TIMERS` (2 min / 10 min / 30 min).
- The hw1 API has no refund or loyalty-accrual endpoint, so `refundPayment` and
  `accrueLoyalty` log the compensating/accrual action. In production they would
  call those APIs with their own idempotency keys. The *charge* is real.
- `DemoFlags` (decline / out-of-stock / store-closed) are demo levers to trigger
  failure branches deterministically; production activities would simply call the
  real systems.
