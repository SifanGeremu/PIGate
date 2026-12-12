#!/usr/bin/env bash
# Max 3 calls, in Docker. Not a held-out id: no task, just a ~33K-token prompt and one bash tool call.
# Call 1 goes to Nemotron (NVIDIA route). The extension then forces a switch to OpenAI gpt-6.2-sol for call 2.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
: "${OPENAI_API_KEY:?}" "${NVIDIA_API_KEY:?}"
OUT="$PWD/evidence/smoke-openai"; mkdir -p "$OUT"; rm -f "$OUT/smoke.jsonl"; touch "$OUT/smoke.jsonl"; chmod 777 "$OUT"; chmod 666 "$OUT/smoke.jsonl"
python3 - > "$OUT/prompt.txt" <<'PY'
print("Filler, ignore it: " + "token " * 33000)
PY
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -e OPENAI_API_KEY -e NVIDIA_API_KEY -e SMOKE_OUT=/out/smoke.jsonl \
  -v "$OUT:/out" -v "$PWD/scripts/smoke-switch-ext.ts:/ext/smoke.ts:ro" -w /tmp pigate-pi:1.9.1 \
  timeout 300 pi --extension /ext/smoke.ts --provider nvidia --model nvidia/nemotron-3-ultra-550b-a55b -p @/out/prompt.txt "Ignore the filler file. Use the bash tool once to run: echo smoke-ok . Then reply with the single word done." > "$OUT/pi-stdout.txt" 2> "$OUT/pi-stderr.txt" || echo "pi exited non-zero"
node --experimental-strip-types scripts/smoke-openai-report.ts 2>&1 | grep -v Warning
