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
  A) MODEL="openai/gpt-6.2-sol"; MODE="A" ;;
  B) MODEL="openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"; MODE="B" ;;
  Best) MODEL="openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"; MODE="Best" ;;
  *) echo "config must be A, B, or Best" >&2; exit 1 ;;
esac

# Keys by config. A needs OpenAI. B needs a Nemotron route. Best needs both. Values never go in the repo.
NEED_OPENAI=0; NEED_NEMOTRON=0
case "$CONFIG" in A) NEED_OPENAI=1 ;; B) NEED_NEMOTRON=1 ;; Best) NEED_OPENAI=1; NEED_NEMOTRON=1 ;; esac
if [ "$NEED_OPENAI" = 1 ] && [ -z "${OPENAI_API_KEY:-}" ]; then
  echo "Stop. Set OPENAI_API_KEY in the environment. Do not put it in the repo." >&2
  exit 1
fi
if [ "$NEED_NEMOTRON" = 1 ] && [ -z "${NVIDIA_API_KEY:-}" ] && [ -z "${OPENROUTER_API_KEY:-}" ]; then
  echo "Stop. Set NVIDIA_API_KEY or OPENROUTER_API_KEY in the environment. Do not put them in the repo." >&2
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
    --ae "PIGATE_NEMOTRON_RPM=${PIGATE_NEMOTRON_RPM:-12}" \
    --ae 'OPENAI_API_KEY=${OPENAI_API_KEY}' \
    --ae 'OPENROUTER_API_KEY=${OPENROUTER_API_KEY}' \
    --ae 'NVIDIA_API_KEY=${NVIDIA_API_KEY}' \
    --mounts-json "[{\"type\":\"bind\",\"source\":\"$PWD/plugin\",\"target\":\"/root/.pi/agent/extensions/pigate\"},{\"type\":\"bind\",\"source\":\"$TRACES\",\"target\":\"/traces\"}]"
done < HELDOUT.md
