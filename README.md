# Cafeteria Pollordo — Web UI

A React (Vite + TypeScript) front-end for the cafeteria Pollordo.
It does parsing, validation and reliable-send logic into the browser so
you can upload a notebook CSV, validate it, and propagate every
payment to the Payments API (`harbour-cloud-26`) — interactively.

## What it does

- **Parse** the CSV (RFC-4180: quotes, escaped `""`, embedded commas, CRLF) — port of `csv.ts`.
- **Validate** every row locally before any network call (coffee type, positive price
  ≤ 2 decimals, ISO-4217 currency, required fields) — port of `validate.ts`.
- **Send** valid rows with:
  - a per-row `Idempotency-Key` (your own, or a deterministic SHA-256 derived from
    file name + line + payment fields — re-running the same file **replays** instead
    of duplicating),
  - exponential backoff + full jitter on transient faults (network, timeout, 5xx, 429),
  - no retry on permanent `4xx`,
  - bounded concurrency.
  — port of `client.ts` (SHA-256 via Web Crypto, fetch via the browser).
- **Report**: live per-row status, a summary, and a downloadable JSON run report.

## CORS / how it talks to the service

`harbour-cloud-26` has **no CORS configured**, so the browser can't POST custom
headers to `http://localhost:8080` cross-origin. Instead this app posts to a
same-origin `/api/...` path and **Vite proxies it** to the service — no server
changes needed.

- Leave the **Central System URL** field empty to use the proxy (recommended).
- Default proxy target is `http://localhost:8080`;

## Run

```bash
# 1. Start the Payments service (in ../harbour-cloud-26)
cd ../harbour-cloud-26 && ./gradlew bootRun

# 2. Start this UI
cd ../cafeteria-pollordo
npm install
npm run dev          # → http://localhost:5173
```

Then: **Load sample** (or drop your own CSV) → optionally tweak options → **Send**.
Try **Send** twice to watch the second run come back as `replayed` (idempotency).

## Run behind the redirect load balancer (homework 2)

[load-balancer/](load-balancer/) contains an HTTP-redirect (302/307) load
balancer that spreads traffic across several Payments service instances —
see its [README](load-balancer/README.md) for the design.

```bash
# 1. Start N backend instances (8081, 8082, ...)
npm run lb:backends          # = ./load-balancer/run-backends.sh 2

# 2. Start the balancer on :8000 (TypeScript, run natively by Node ≥ 22.18)
npm run lb                   # = node load-balancer/src/server.ts

# 3. Point the UI's proxy at the balancer instead of a single instance
VITE_PROXY_TARGET=http://localhost:8000 npm run dev
```

The Vite proxy follows the balancer's redirects server-side (the Payments
service has no CORS, so the browser couldn't follow them cross-origin itself).

## Build

```bash
npm run build        # type-checks (tsc) + bundles to dist/
npm run preview
```
