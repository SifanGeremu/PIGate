#!/usr/bin/env bash
# One held-out id: A, B and Best in that order, or just the configs named in $2. No retries. Each step is imported and key-checked.
# A step that fails is logged here and the next one still runs; a person reads the log to say why.
set -uo pipefail
cd "$(dirname "$0")/.."
ID="${1:?usage: scripts/heldout-id.sh <id from HELDOUT.md> [configs, default "A B Best"]}"
CONFIGS="${2:-A B Best}"
grep -Fxq "$ID" HELDOUT.md || { echo "Stop. $ID is not in HELDOUT.md." >&2; exit 1; }
for CONFIG in $CONFIGS; do
  echo "$(date -u +%FT%TZ) start $CONFIG $ID"
  if bash scripts/run-heldout.sh "$CONFIG" "$ID"; then
    JOB=$(ls -d "runs/$CONFIG/$ID/harbor"/*/ 2>/dev/null | tail -1)
    if [ -z "$JOB" ] || ! node --experimental-strip-types scripts/import-harbor-run.ts "$CONFIG" "$ID" "$JOB"; then
      echo "$(date -u +%FT%TZ) IMPORT FAILED $CONFIG $ID"
    fi
  else
    echo "$(date -u +%FT%TZ) HARBOR FAILED $CONFIG $ID"
  fi
  npm run --silent check-keys || echo "$(date -u +%FT%TZ) KEY CHECK FAILED after $CONFIG $ID"
  echo "$(date -u +%FT%TZ) done $CONFIG $ID"
done
