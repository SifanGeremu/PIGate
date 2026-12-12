#!/usr/bin/env bash
# Background job. Phase 1: A (gpt-6.2-sol pinned) on the five ids. Phase 2: Best (OpenAI upper tier).
# Phase 3: reruns of the B runs that a rate limit cut short, once each. One run at a time (each task needs
# about 4 GB and the machine has little free memory). Resumable. Writes logs/run-all-openai.log.
# Stops starting runs at 19:15 UTC (today). Stops everything if OpenAI spend passes 10 USD, a key leaks,
# or a run ends on a quota/billing error. Never retries a run in a loop.
set -uo pipefail
cd "$(dirname "$0")/.."
mkdir -p logs
LOG=logs/run-all-openai.log
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$LOG"; }
export PATH="$HOME/.local/bin:$PATH"
set -a; . ./.env; set +a
echo $$ > logs/run-all-openai.pid

STOP_EPOCH=${PIGATE_STOP_EPOCH:-$(date -u -d "$(date -u +%F) 19:15:00" +%s)} # override is for dry-run tests only
SPEND_LIMIT_USD=10
mapfile -t IDS < <(sed 's/\r$//' HELDOUT.md | grep -v '^$')
# B runs a rate limit cut short. Order is HELDOUT.md order. Reads like RESULTS.md: last assistant message was a 429.
B_RERUN=(nesquena__hermes-webui-330_interface copier-org__copier-2646 olofk__fusesoc-776_interface sigma67__ytmusicapi-909_interface)

mark_not_run() { # config id reason
  mkdir -p "runs/$1/$2"
  printf '{"task_id":"%s","config":"%s","status":"not run: %s"}\n' "$2" "$1" "$3" > "runs/$1/$2/not-run.json"
  log "NOT RUN $1 $2: $3"
}
latest_job() { ls -d "runs/$1/$2/harbor"/*/ 2>/dev/null | tail -1; }
# true if the last assistant message of the latest attempt was a quota/billing/credits error
limit_error() {
  local job; job=$(latest_job "$1" "$2"); [ -z "$job" ] && return 1
  local f; for f in "$job"*/agent/pi.txt; do
    [ -f "$f" ] || continue
    grep '"stopReason":"error"' "$f" | tail -1 | grep -qiE 'insufficient_quota|billing|exceeded your current quota|payment required|"code":402|402:' && return 0
  done
  return 1
}
rest_not_run() { # reason; marks every A and Best id with no result and no marker yet
  local c i
  for c in A Best; do for i in "${IDS[@]}"; do
    [ -f "runs/$c/$i/result.json" ] || [ -f "runs/$c/$i/not-run.json" ] || mark_not_run "$c" "$i" "$1"
  done; done
}
stop_all() { log "STOP ALL: $1"; rest_not_run "$1"; exit 1; }
past_deadline() { [ "$(date -u +%s)" -ge "$STOP_EPOCH" ]; }

run_one() { # config id
  local c=$1 i=$2
  if past_deadline; then mark_not_run "$c" "$i" "start deadline 19:15 UTC passed before this run could start"; return; fi
  if [ "$c" != B ]; then
    node --experimental-strip-types scripts/spend.ts "$SPEND_LIMIT_USD" 2>&1 | grep -v Warning | tee -a "$LOG"
    [ "${PIPESTATUS[0]}" = 0 ] || stop_all "stopped: OpenAI spend passed $SPEND_LIMIT_USD USD"
  fi
  rm -f "runs/$c/$i/not-run.json"
  log "START $c $i"
  bash scripts/heldout-id.sh "$i" "$c" 2>&1 | grep -v "^$" | tail -40 >> "$LOG"
  if [ ! -f "runs/$c/$i/result.json" ]; then mark_not_run "$c" "$i" "run ended with no usable result (no provider tokens or import refused); attempt kept in runs/$c/$i/harbor"; fi
  npm run --silent check-keys >> "$LOG" 2>&1 || stop_all "stopped: key-leak check failed after $c $i"
  if limit_error "$c" "$i"; then stop_all "stopped: quota or billing error on $c $i"; fi
  log "END $c $i"
}

log "job start. stop-starting-new-runs epoch $STOP_EPOCH (19:15 UTC)"
for i in "${IDS[@]}"; do [ -f "runs/A/$i/result.json" ] && { log "SKIP A $i (finished)"; continue; }; run_one A "$i"; done
for i in "${IDS[@]}"; do [ -f "runs/Best/$i/result.json" ] && { log "SKIP Best $i (finished)"; continue; }; run_one Best "$i"; done
for i in "${B_RERUN[@]}"; do
  if [ -f "runs/B/$i/rerun.done" ]; then log "SKIP B $i (already rerun once)"; continue; fi
  if past_deadline; then log "B $i not rerun: start deadline 19:15 UTC passed (its cut-short result stays)"; continue; fi
  n=$(ls "runs/B/$i/harbor" 2>/dev/null | wc -l)
  mv "runs/B/$i/result.json" "runs/B/$i/result-attempt$n.json" 2>/dev/null
  [ -d "runs/B/$i/pigate-traces" ] && mv "runs/B/$i/pigate-traces" "runs/B/$i/pigate-traces-attempt$n"
  echo "rerun after 429, attempt $((n+1))" > "runs/B/$i/rerun.done"
  run_one B "$i"
done
log "job end"
