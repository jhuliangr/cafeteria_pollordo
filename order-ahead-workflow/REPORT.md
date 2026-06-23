# StarHarbour Order-Ahead — Design Report

## 1. Engine choice & justification

**Chosen: Temporal (TypeScript SDK).**

The order is a *long-running, branchy, stateful* process: it sleeps for minutes,
wakes on external events (barista, pickup, cancel, substitution), races those
events against timers, and must compensate partial work on failure. That is
exactly the shape that **durable-code** engines handle best — I get to write the
state machine as ordinary, readable control flow (`if`, `try/catch`, `await`,
loops) and the engine makes it durable for free.

Why Temporal specifically, against the alternatives in the brief:

- **vs Cadence** — Temporal is the actively-developed successor with the same
  programming model (workflows/activities/signals/queries/timers). It ships a
  single-binary local dev server (`temporal server start-dev`) with an embedded
  DB and Web UI, so there's no Cassandra/MySQL cluster to stand up just to run
  the demo. Less operational friction, identical concepts.
- **vs AWS Step Functions** — Step Functions keeps the workflow as declarative
  JSON (ASL) and pushes the real logic into Lambdas. For this problem the
  interesting part *is* the logic (the substitution sub-flow, the
  cancel-before-vs-after-drinks policy, the SLA-escalate-then-keep-waiting loop).
  Expressing that as Choice/Catch states fragments it across many Lambdas and a
  big JSON blob; in code it's one coherent function. Step Functions also locks
  the demo to AWS tooling.
- **vs own implementation** — I would have had to build event-sourcing, replay,
  durable timers and retry myself — the exact thing the assignment says to spend
  effort *not* re-implementing. The engine gives durability; my job is the
  business design (idempotency + compensation), which is where the effort went.
- **TypeScript** — matches the rest of this coursework (the hw1 uploader is TS),
  and the hw1 Payments API is a plain HTTP call from an activity.

What the engine gives me and what stays my job: Temporal guarantees **durable
execution** — the workflow's progress (its event history) is persisted
server-side and replayed after any crash, so locals, the call stack and pending
timers survive restarts (F6). It does **not** give business rollback:
**idempotency** of the charge and **compensation** of completed steps are mine to
design (sections 3–4).

## 2. Determinism

Temporal achieves durability by **replaying** the workflow function from its
event history after every restart (and to resume from a wait). For replay to
reconstruct the exact same state, the workflow code must be **deterministic**:
given the same history it must take the same path and make the same calls. So
`workflows.ts` obeys these rules:

- **No I/O, no `fetch`, no DB** in the workflow. Every side effect goes through
  `proxyActivities(...)`; activities run once, and their *results* are recorded
  in history and replayed (not re-executed).
- **No wall-clock or randomness.** No `Date.now()`, `Math.random()`, `setTimeout`,
  `uuid()`. Time is expressed only as the timeout argument of `condition()` /
  `sleep()`, which Temporal turns into durable timers. Where I need a unique,
  stable id (the payment idempotency key) I derive it from the **workflowId**
  inside the activity — deterministic across retries.
- **External input only via signals/queries.** The customer/barista events
  arrive as signals whose handlers set plain variables; the workflow observes
  them with `condition()`. Signals are recorded in history, so they replay in the
  same order.
- **Pure data is fine in the workflow.** `PRICE_LIST` is a constant map, so
  re-pricing a substituted line is pure and safe to do inline.
- Effects that *could* be duplicated by replay/retry are made **idempotent** at
  the activity boundary (the payment — section 3).

(One subtlety I hit and fixed: an activity's `ApplicationFailure` reaches the
workflow wrapped in an `ActivityFailure`, so the branch logic walks the
`.cause` chain — `appFailure()` in `workflows.ts` — to classify
`PaymentDeclined` / `OutOfStock`. Deterministic, since it's pure.)

## 3. Idempotency — "exactly one charge"

`takePayment` charges each order line against the hw1 Payments API with a
**deterministic** `Idempotency-Key = ${workflowId}:${coffeeType}`. The hw1 API
keys payments on `Store-Id × Idempotency-Key`: a first call returns `201`, a
repeat returns `200` echoing the original payment.

This makes the charge safe under the two ways it can be re-driven:

1. **Activity retry after timeout (F1).** With Toxiproxy injecting 8 s of latency
   against a 5 s `startToCloseTimeout`, the request *reaches and is recorded by*
   the server, but the activity times out before the response arrives. Temporal
   retries with backoff; the retry reuses the same key, so the server replays
   (`200`) instead of creating a duplicate. Verified: across many retries the
   server's payment count rose by **exactly 2** (one per line) and the result
   shows `replayed: true`.
2. **Workflow replay after a crash (F6).** Replay never re-invokes a completed
   activity — it replays the recorded result — so a crash after the charge does
   not re-charge. Verified: payment count unchanged across a worker kill/restart.

`PaymentDeclined` / `PaymentRejected` (4xx) are thrown **non-retryable**, so a
genuine decline short-circuits the retry policy immediately (F2) rather than
hammering the issuer.

## 4. Compensation & cancellation policy

I model the two reversible steps as a **saga**: each completed compensable step
has a compensating activity, run in reverse on any abort path.

| Step | Forward | Compensation |
|---|---|---|
| Inventory | `reserveInventory` | `releaseInventory` |
| Payment | `takePayment` | `refundPayment` |

`compensate({ refund, release })` runs only the compensations that the **phase
and policy** call for:

| Situation | Inventory | Payment | Final state |
|---|---|---|---|
| Validation fails (store closed / unknown coffee) | nothing reserved | nothing charged | `FAILED` |
| Payment **permanently declined** (F2) | **release** | never charged | `FAILED`, no loyalty |
| Out of stock, declined / **deadline passes** (F3) | release | refund *if* already charged (none yet) | `CANCELLED` |
| Cancel **before drinks made** (F4) | **release** | **refund** | `CANCELLED` |
| Cancel **after drinks made** | keep (already consumed) | **no refund** (waste) | `CANCELLED` |
| Never collected (F5) | keep (already consumed) | **no refund** (waste) | `ABANDONED` |
| Happy path | consumed | charged | `COMPLETED` |

The key policy decision is **cancellation behaviour differs before vs after the
drinks are made**, exactly as the brief asks:

- **Before** the barista finishes: the customer gets a **full refund** and the
  reservation is **released** — nothing has been physically produced.
- **After** the drinks are made (a late cancel, or a no-show that trips the
  pickup-expiry timer): a **waste policy** applies — the charge **stands**, no
  refund, and inventory is *not* released because it has already been turned into
  cups of coffee. The customer is notified why.

**Brew-SLA escalation** is handled separately from compensation: if the barista
hasn't finished within the SLA, the workflow escalates **once** (notify manager +
comp the customer) and then **keeps waiting** for the drinks — escalation is a
mitigation, not an abort.

**Two kinds of "cancel".** The customer `cancel` *signal* is normal business flow
and follows the table above. A Temporal *workflow cancellation* (operator action)
is caught separately via `isCancellation` and best-effort compensates everything
done so far.

## 5. What was actually verified

All eight scenarios were run end-to-end against a live Temporal dev server, the
real worker, the real hw1 Payments API and Toxiproxy. Outcomes match the table
in the README — including the F1 "delta = 2 charges" idempotency check and the F6
"payment count unchanged across crash" durability check.
