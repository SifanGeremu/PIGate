#!/usr/bin/env bash
# Regenerates RESULTS.md, FAILURES.md, BRIER.md (and DRIFT.md, INTERVIEW_NOTES.md) by script, runs the tests and the
# key-leak check, and makes a LOCAL commit as Sifan Geremu. Pushes nothing. Safe to run by hand at any time.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
LOG=logs/finalize.log
mkdir -p logs
say() { echo "$(date -u +%FT%TZ) $*" | tee -a "$LOG"; }
say "finalize start"
NODE="node --experimental-strip-types"
npm run --silent results 2>&1 | grep -v Warning | tee -a "$LOG" || say "RESULTS FAILED (see line above); RESULTS.md left as it was"
for s in failures brier drift interview; do $NODE "scripts/$s.ts" 2>&1 | grep -v Warning | tail -1 | tee -a "$LOG" >/dev/null || say "$s FAILED"; done
npm test 2>&1 | grep -E "^ℹ (pass|fail)" | tee -a "$LOG"
KEYS=clean
npm run --silent check-keys 2>&1 | tee -a "$LOG" || KEYS="FAILED"
$NODE scripts/spend.ts 2>&1 | grep -v Warning | tee -a "$LOG"
if [ "$KEYS" = FAILED ]; then say "key-leak check FAILED: not committing"; exit 1; fi
git add -A runs runs-old traces traces-old RESULTS.md FAILURES.md BRIER.md DRIFT.md INTERVIEW_NOTES.md KNOWN_GAPS.md evidence 2>&1 | tail -2
/usr/bin/git -c user.name="Sifan Geremu" -c user.email="$(git log -1 --format=%ae)" commit -q -m "Finalize: regenerate RESULTS, FAILURES, BRIER, DRIFT, INTERVIEW_NOTES from runs/ and traces/ (script, local commit)" && say "committed $(git log -1 --format=%h)" || say "nothing to commit"
