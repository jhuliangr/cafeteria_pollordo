#!/usr/bin/env bash
#
# Starts N instances of the StarHarbour Payments service (../../harbour-cloud-26)
# on consecutive ports, ready to sit behind the redirect load balancer.
#
#   ./run-backends.sh        # 2 instances: 8081, 8082
#   ./run-backends.sh 3      # 3 instances: 8081, 8082, 8083
#
# The professor's repo is only BUILT and RUN here — never modified. Instances
# are launched from the packaged jar (java -jar), where the developmentOnly
# docker-compose/Toxiproxy integration is not on the classpath, so no Docker
# is needed and the ports 8474/9091 never clash between instances.

set -euo pipefail

N=${1:-2}
BASE_PORT=${BASE_PORT:-8081}
SERVICE_DIR="$(cd "$(dirname "$0")/../../harbour-cloud-26" && pwd)"

echo "Building Payments service jar from $SERVICE_DIR ..."
(cd "$SERVICE_DIR" && ./gradlew -q bootJar)
JAR=$(ls "$SERVICE_DIR"/build/libs/*.jar | grep -v plain | head -1)
echo "Jar: $JAR"

pids=()
cleanup() {
  echo
  echo "Stopping instances: ${pids[*]}"
  kill "${pids[@]}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for ((i = 0; i < N; i++)); do
  port=$((BASE_PORT + i))
  log="/tmp/payments-$port.log"
  java -jar "$JAR" --server.port="$port" >"$log" 2>&1 &
  pids+=($!)
  echo "Instance #$((i + 1)) -> http://localhost:$port (pid $!, log $log)"
done

echo
echo "All $N instances launching. Ctrl-C stops them all."
wait
