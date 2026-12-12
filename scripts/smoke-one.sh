#!/usr/bin/env bash
# One Harbor task that is not in HELDOUT.md.
# Output goes to smoke-runs/. Traces go to smoke-traces/, never traces/.
# Harbor 0.28.0, agent adapter pi (harbor.agents.installed.pi).
# Pi 1.9.1 is passed with --ak version=1.9.1.
set -euo pipefail
cd "$(dirname "$0")/.."

ID="${1:?usage: scripts/smoke-one.sh <tuning-task-id>}"
if [ -f HELDOUT.md ] && grep -Fxq "$ID" HELDOUT.md; then
  echo "Stop. ${ID} is in HELDOUT.md. Pick a tuning id." >&2
  exit 1
fi
if [ -z "${GEMINI_API_KEY:-}" ] && [ -n "${GOOGLE_API_KEY:-}" ]; then
  export GEMINI_API_KEY="$GOOGLE_API_KEY"
fi
if [ -z "${GEMINI_API_KEY:-}" ] || [ -z "${OPENROUTER_API_KEY:-}" ]; then
  echo "Stop. Set GEMINI_API_KEY and OPENROUTER_API_KEY in the environment. Do not put them in the repo." >&2
  exit 1
fi

case "$ID" in
  */*) TASK="$ID" ;;
  *) TASK="swe-rebench/$ID" ;;
esac

mkdir -p smoke-runs smoke-traces
harbor run \
  -y \
  -d swe-rebench/swe-rebench-leaderboard \
  -a pi \
  --ak version=1.9.1 \
  -m openrouter/nvidia/nemotron-3-ultra-550b-a55b:free \
  -i "$TASK" \
  -o "smoke-runs/$ID/harbor" \
  --ae "PIGATE_MODE=Best" \
  --ae "PIGATE_TASK_ID=$ID" \
  --ae "PIGATE_TRACE_DIR=/smoke-traces" \
  --ae "PIGATE_ENGINE=${PIGATE_ENGINE:-rules}" \
  --ae "PIGATE_GEMINI_RPM=${PIGATE_GEMINI_RPM:-4}" \
  --ae "PIGATE_TUNING=${PIGATE_TUNING:-}" \
  --ae 'GEMINI_API_KEY=${GEMINI_API_KEY}' \
  --ae 'OPENROUTER_API_KEY=${OPENROUTER_API_KEY}' \
  --ae 'NVIDIA_API_KEY=${NVIDIA_API_KEY}' \
  --mounts-json "[{\"type\":\"bind\",\"source\":\"$PWD/plugin\",\"target\":\"/root/.pi/agent/extensions/pigate\"},{\"type\":\"bind\",\"source\":\"$PWD/smoke-traces\",\"target\":\"/smoke-traces\"}]"
