# Redirect Load Balancer

Zero-dependency Node/TypeScript load balancer for the StarHarbour Payments
service. Instead of proxying, it answers each request with an HTTP redirect to a healthy instance;
the client then talks to that instance directly.

## Run

```bash
./run-backends.sh 2     # instances on :8081 and :8082 (builds the jar, java -jar)
node src/server.ts      # balancer on :8000 (Node ≥ 22.18 runs TS natively)
curl -iL "http://localhost:8000/api/v1/payments?storeId=store-1"

# Web UI through it (Vite proxy follows the redirects server-side — no CORS on the service):
cd .. && VITE_PROXY_TARGET=http://localhost:8000 npm run dev
```

Env vars (defaults in parentheses): `PORT` (8000), `INSTANCES` (8081,8082),
`STRATEGY` (sticky), `REDIRECT_MODE` (smart), `HEALTH_PATH`,
`HEALTH_INTERVAL_MS` (3000), `HEALTH_TIMEOUT_MS` (2000), `UNHEALTHY_AFTER` (2),
`HEALTHY_AFTER` (2) — full reference in [src/config.ts](src/config.ts).

## The four assignment questions

**HTTP 302** — `GET`/`HEAD` get `302 Found`. Body-carrying methods get `307`:
clients rewrite POST→GET when following a 302 (RFC 9110), which would drop the
payment body. `Cache-Control: no-store` keeps clients coming back for a fresh
decision. `REDIRECT_MODE=strict-302` forces 302 everywhere (demo of the trap).

**List of services** — static `INSTANCES` env var + runtime registration API:
`GET/POST /lb/instances`, `DELETE /lb/instances?url=...`, `GET /lb/health`.
New instances receive no traffic until they pass health checks.

**Health checks** — active probe of `GET /api/v1/payments?storeId=lb-health-probe`
every 3 s (no dedicated health endpoint exists and we can't add one; this
read-only call exercises the full stack). Flap damping: DOWN after 2
consecutive failures, UP after 2 consecutive successes. Zero healthy instances
→ `503` + `Retry-After`. Passive checks are impossible in a redirect LB: after
the redirect the client bypasses us.

**Algorithm** — `sticky` (default): rendezvous hashing on `Store-Id`, falling
back to round-robin without it. Required for correctness: idempotency keys
live in per-instance memory, so a retry landing elsewhere would duplicate the
payment; hashing pins each store to one instance while stores spread across
the fleet. Rendezvous (vs `hash % n`) remaps only the stores of a removed
instance. Also available: `round-robin`, `random`. Least-connections is ruled
out — a redirect LB never observes request lifetimes.

## Code layout

`src/server.ts` is the composition root wiring independent modules:
[config.ts](src/config.ts) (env → typed config), [registry.ts](src/registry.ts)
(instance pool), [health.ts](src/health.ts) (prober), [strategies.ts](src/strategies.ts)
(pure pick functions), [http/](src/http/) (admin API, redirect response, helpers).
Type-check with `npm run lb:typecheck`.
