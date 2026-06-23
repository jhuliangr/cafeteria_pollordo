#!/usr/bin/env bash
#
# payments-up.sh — start the hw1 Payments API (:8080) behind a standalone
# Toxiproxy (:9091, mgmt :8474), no Docker required. Leave this running in its
# own terminal; Ctrl-C tears everything down.
#
# The workflow's payment activity talks to :9091 (Toxiproxy), so demo scripts
# can inject latency/blackhole to exercise F1 without touching app code.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"     # module_12/
APP_DIR="$ROOT/harbour-cloud-26"
TOXI_SERVER="$ROOT/toxiproxy-bin/toxiproxy-server"
JAVA_HOME_DIR="${JAVA_HOME:-$HOME/.sdkman/candidates/java/25.0.2-open}"

API=http://localhost:8474
DIRECT=http://localhost:8080

APP_PID=""; TOXI_PID=""
log()  { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
note() { printf '   %s\n' "$*"; }

cleanup() {
  log "Tearing down payments + toxiproxy"
  [ -n "$APP_PID" ]  && kill "$APP_PID"  2>/dev/null
  [ -n "$TOXI_PID" ] && kill "$TOXI_PID" 2>/dev/null
  pkill -9 -f "CloudApplication" 2>/dev/null
  pkill -9 -f "toxiproxy-server" 2>/dev/null
  note "done."
}
trap cleanup EXIT INT TERM

wait_for() { local url="$1" label="$2" i; for i in $(seq 1 60); do
  curl -s -m 2 -o /dev/null "$url" && { note "$label up."; return 0; }; sleep 1; done
  echo "ERROR: $label did not come up ($url)"; exit 1; }

log "Starting Spring Boot Payments app on :8080 (Toxiproxy sidecar disabled)"
( cd "$APP_DIR" && JAVA_HOME="$JAVA_HOME_DIR" \
  ./gradlew bootRun --args='--spring.docker.compose.enabled=false' >/tmp/payments-app.log 2>&1 ) &
APP_PID=$!
wait_for "$DIRECT/api/v1/payments?storeId=store-london-01" "Payments app"

log "Starting standalone toxiproxy-server (mgmt :8474)"
"$TOXI_SERVER" -host 0.0.0.0 >/tmp/toxiproxy.log 2>&1 &
TOXI_PID=$!
wait_for "$API/version" "Toxiproxy"

log "Creating proxy :9091 -> localhost:8080"
curl -s -X POST "$API/proxies" -d '{
  "name":"payments","listen":"0.0.0.0:9091","upstream":"localhost:8080","enabled":true
}' >/dev/null
note "Workflow worker should use PAYMENTS_BASE_URL=http://localhost:9091"

log "Ready. Payments via :9091. Press Ctrl-C to stop."
while true; do sleep 3600; done
