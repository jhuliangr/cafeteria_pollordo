# StarHarbour Order — State Diagram

The **single Order workflow instance** is the source of truth. Boxes are
`OrderStatus` values; solid edges are the happy path; dashed edges are the
failure / event branches (F1–F6).

```mermaid
stateDiagram-v2
    [*] --> PLACED
    PLACED --> VALIDATING

    VALIDATING --> RESERVING_INVENTORY: priced OK
    VALIDATING --> FAILED: invalid / store closed

    RESERVING_INVENTORY --> AWAITING_PAYMENT: reserved
    RESERVING_INVENTORY --> AWAITING_SUBSTITUTION: out of stock (F3)

    AWAITING_SUBSTITUTION --> RESERVING_INVENTORY: accept -> re-reserve
    AWAITING_SUBSTITUTION --> CANCELLED: decline / deadline (F3)\nrelease + refund(if any)

    AWAITING_PAYMENT --> IN_PREPARATION: paid (exactly one charge, F1)
    AWAITING_PAYMENT --> FAILED: declined (F2)\nrelease inventory, no loyalty

    IN_PREPARATION --> IN_PREPARATION: brew-SLA breach -> escalate (comp/notify mgr)
    IN_PREPARATION --> READY_FOR_PICKUP: all drinks ready (barista signal)
    IN_PREPARATION --> CANCELLED: cancel before drinks made (F4)\nrefund + release

    READY_FOR_PICKUP --> COLLECTED: customer collects (signal)
    READY_FOR_PICKUP --> ABANDONED: pickup timer fires (F5)\nwaste policy, no refund
    READY_FOR_PICKUP --> CANCELLED: late cancel after drinks made\nwaste policy, no refund

    COLLECTED --> ACCRUING_LOYALTY
    ACCRUING_LOYALTY --> COMPLETED

    COMPLETED --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
    ABANDONED --> [*]
```

## Events (signals) vs timers vs activities

| Kind | What | Mechanism |
|---|---|---|
| **Activity** (retryable side effect) | validate&price, reserve/release inventory, take/refund payment, hand to barista, notify, accrue loyalty, escalate | `proxyActivities` + retry policy |
| **Signal** (external event, async) | `baristaStarted`, `drinkReady`, `pickedUp`, `cancel`, `substitutionDecision` | `defineSignal` + `setHandler`, read via `condition()` |
| **Query** (read state) | `getState` | `defineQuery` + `setHandler` |
| **Timer** (durable sleep) | substitution deadline, brew SLA, pickup expiry | timeout arg of `condition()` |

## Compensation (saga) summary

| Abort path | Inventory | Payment | Final state |
|---|---|---|---|
| Validation fails | (not reserved) | (not charged) | FAILED |
| Out of stock, no/declined sub (F3) | release | refund if charged (none yet) | CANCELLED |
| Payment declined (F2) | release | — (never charged) | FAILED |
| Cancel **before** drinks made (F4) | release | **refund** | CANCELLED |
| Cancel **after** drinks made | keep (consumed) | **no refund** (waste) | CANCELLED |
| Never collected (F5) | keep (consumed) | **no refund** (waste) | ABANDONED |
| Happy path | consumed | charged | COMPLETED |
