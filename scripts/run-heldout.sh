#!/usr/bin/env bash
# Run one configuration on every id in HELDOUT.md, or on one id if a second argument is given.
# The id must be listed in HELDOUT.md. A and B decision traces go next to their run, never into traces/.
# Stops if PREDICTIONS.md is not committed, or if HELDOUT.md is missing.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! git log --pretty=%H -- PREDICTIONS.md | grep -q .; then
  echo "Stop. PREDICTIONS.md is not committed. Commit it before any held-out run." >&2
  exit 1
fi
if [ ! -f HELDOUT.md ]; then
  echo "Stop. HELDOUT.md is not in the repo. Do not invent task ids." >&2
  exit 1
fi

if [ -n "${PIGATE_TUNING:-}" ] || ! { [ -z "${PIGATE_ENGINE:-}" ] || [ "$PIGATE_ENGINE" = rules ] || [ "$PIGATE_ENGINE" = heuristic ]; }; then
  echo "Stop. A held-out run may use only the rules or heuristic engine, and PIGATE_TUNING must be unset." >&2
  exit 1
fi

CONFIG="${1:?usage: scripts/run-heldout.sh A|B|Best [id]}"
ONLY="${2:-}"
case "$CONFIG" in
  A) MODEL="google/gemini-4-hydrogen"; MODE="A" ;;
  B) MODEL="openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"; MODE="B" ;;
  Best) MODEL="openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"; MODE="Best" ;;
  *) echo "config must be A, B, or Best" >&2; exit 1 ;;
esac

if [ -z "${GEMINI_API_KEY:-}" ] && [ -n "${GOOGLE_API_KEY:-}" ]; then
  export GEMINI_API_KEY="$GOOGLE_API_KEY"
fi
if [ -z "${GEMINI_API_KEY:-}" ] || [ -z "${OPENROUTER_API_KEY:-}" ]; then
  echo "Stop. Set GEMINI_API_KEY and OPENROUTER_API_KEY in the environment. Do not put them in the repo." >&2
  exit 1
fi

mkdir -p "runs/$CONFIG" traces
while IFS= read -r ID || [ -n "$ID" ]; do
  ID="${ID%%$'\r'}"
  [ -z "$ID" ] && continue
  [ -n "$ONLY" ] && [ "$ID" != "$ONLY" ] && continue
  if [ "$MODE" = Best ]; then TRACES="$PWD/traces"; else TRACES="$PWD/runs/$CONFIG/$ID/pigate-traces"; fi
  mkdir -p "$TRACES"
  case "$ID" in
    */*) TASK="$ID" ;;
    *) TASK="swe-rebench/$ID" ;;
  esac
  harbor run \
    -y \
    --agent-setup-timeout-multiplier 3 \
    -d swe-rebench/swe-rebench-leaderboard \
    -a pi \
    --ak version=1.9.1 \
    -m "$MODEL" \
    -i "$TASK" \
    -o "runs/$CONFIG/$ID/harbor" \
    --ae "PIGATE_MODE=$MODE" \
    --ae "PIGATE_TASK_ID=$ID" \
    --ae "PIGATE_TRACE_DIR=/traces" \
    --ae "PIGATE_ENGINE=${PIGATE_ENGINE:-rules}" \
    --ae "PIGATE_GEMINI_RPM=${PIGATE_GEMINI_RPM:-4}" \
    --ae 'GEMINI_API_KEY=${GEMINI_API_KEY}' \
    --ae 'OPENROUTER_API_KEY=${OPENROUTER_API_KEY}' \
    --ae 'NVIDIA_API_KEY=${NVIDIA_API_KEY}' \
    --mounts-json "[{\"type\":\"bind\",\"source\":\"$PWD/plugin\",\"target\":\"/root/.pi/agent/extensions/pigate\"},{\"type\":\"bind\",\"source\":\"$TRACES\",\"target\":\"/traces\"}]"
done < HELDOUT.md
