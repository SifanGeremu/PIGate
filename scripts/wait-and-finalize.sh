#!/usr/bin/env bash
# Waits until 19:30 UTC today or until the run-all job (pid in logs/run-all-openai.pid) ends, whichever is first,
# then runs scripts/finalize.sh. Started detached.
cd "$(dirname "$0")/.."
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s logs/run-all-openai.pid ] && break; sleep 2; done
PID=$(cat logs/run-all-openai.pid 2>/dev/null)
END=$(date -u -d "$(date -u +%F) 19:30:00" +%s)
while [ "$(date -u +%s)" -lt "$END" ] && [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; do sleep 30; done
echo "$(date -u +%FT%TZ) wait-and-finalize: running finalize (run-all pid $PID alive: $(kill -0 "$PID" 2>/dev/null && echo yes || echo no))" >> logs/finalize.log
bash scripts/finalize.sh
