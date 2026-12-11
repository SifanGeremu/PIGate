#!/usr/bin/env bash
# Runs inside the Pi image. Does not send a provider request unless both keys
# are set and PIGATE_SMOKE=1. A skipped request is not a passing smoke test.
set -euo pipefail
pi --version
test -f /opt/pigate/src/pi/extension.ts
if [ -z "${OPENROUTER_API_KEY:-}" ] || { [ -z "${GEMINI_API_KEY:-}" ] && [ -z "${GOOGLE_API_KEY:-}" ]; }; then
  echo "smoke: both provider keys are not in the container. No request was sent."
  exit 0
fi
if [ "${PIGATE_SMOKE:-}" != "1" ]; then
  echo "smoke: keys are present. Set PIGATE_SMOKE=1 to send the long first request. No request was sent."
  exit 0
fi
export GEMINI_API_KEY="${GEMINI_API_KEY:-$GOOGLE_API_KEY}"
python3 - <<'PY'
text = "Estimate only. " + ("token " * 33000)
open("/tmp/pigate-prompt.txt", "w").write(text)
print("wrote /tmp/pigate-prompt.txt", len(text), "chars")
PY
echo "smoke: sending the prompt through Pi. Read the trace for the provider's token count."
pi --extension /opt/pigate/src/pi/extension.ts -p "$(cat /tmp/pigate-prompt.txt)" --provider google --model gemini-4-hydrogen
