#!/usr/bin/env bash
# Runs the held-out ids in HELDOUT.md order for the configs named in $1 (default "A B Best").
# No retries. Two chains may run side by side if they use different providers (see DESIGN.md).
set -uo pipefail
cd "$(dirname "$0")/.."
CONFIGS="${1:-A B Best}"
while IFS= read -r ID || [ -n "$ID" ]; do
  ID="${ID%%$'\r'}"; [ -z "$ID" ] && continue
  case " ${SKIP_IDS:-} " in *" $ID "*) continue ;; esac
  bash scripts/heldout-id.sh "$ID" "$CONFIGS"
done < HELDOUT.md
