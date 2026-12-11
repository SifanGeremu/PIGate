# Known gaps

- `HELDOUT.md` is committed and has not been run. There are no Harbor outputs and no `RESULTS.md`. Do not start A, B, or Best until that is asked for. The earlier smoke in this environment sent no provider request.
- The 9 Dec 2026 probe (Pi 1.8.0, other Gemini models) reported `cache_read` and `cache_write` as 0 on every call. If Hydrogen or Nemotron do the same, the warm/cold estimates will not match the bill. The trace keeps both numbers so the drift is visible.
- Nemotron's cache-read rate is the OpenRouter headline ($0.10, checked 11 Dec 2026). Other hosts on that page differ. Cache-write premium is unpublished for both models and is modelled as $0.
- The lower reference price is the paid list. The route we call is `:free`, whose own page lists $0. Actual spend is $0 either way. List-price cost is computed, not paid.
- `scripts/import-harbor-run.ts` still writes one `reference_usd` for a Best run, using the lower list on the task's token totals. `RESULTS.md` does not print that number. It recomputes from the trace, each call at that call's model, with the same function as the receipt.
- Gemini quota is per project. Extra keys in one project do not add quota. Extra OpenRouter keys may not raise the free-tier limit. The pool still rotates and logs the slot id.
- Key rotation writes `process.env` and, on the next turn that stays, calls `setModel` on the current model so Pi rebuilds the client. If that call returns false, the old client may keep the old key. Harbor 0.28.0 writes `--ae` into `config.json`. A raw key is stored as `${NAME}` when it matches the shell, and otherwise as a fragment (`first4****last3`). The runner now passes `${GEMINI_API_KEY}` and `${OPENROUTER_API_KEY}` so the secret is not on the command line and not in that file. Harbor still resolves those templates from the shell at runtime.
- A 429/503 is only allowed to change model on a later turn, and only after the error state machine says to leave the provider. Pi's own retries may not wait for the 250ms / 500ms backoff.
- `setModel` on Pi 1.9.1 for this cross-provider pair was not run. The adapter treats `false` as stay. Compaction is also marked from `session_before_compact` and from a new compaction entry in the session. If Pi compacts without either, the cache flag stays warm.
- The Harbor mount assumes the agent home is `/root`. If it is not, Pi will not load the plugin and Best will be whatever `-m` pinned.
- Prefix size comes from `getContextUsage()`. When that is missing, economic switches are refused. A floor or a provider failure can still switch, and the estimate then uses a zero prefix. That estimate is weaker.
- Latency is the plugin's wall clock around the previous assistant message, not the provider's latency.
- A tool failure latches when `isError` is set, when a numeric exit code is not 0, or when the tool text has a line `Exit code: N` with N not 0. A failure that is only a sentence, with none of those, does not latch. Later easy turns in a session that did latch will not step down.
- `policy.yaml` is JSON plus `#` comments. It is valid YAML. The loader does not accept arbitrary YAML.
- Traces store a 2,000 character excerpt of the task text (`TASK_TEXT_EXCERPT`), plus the full character count. They are not a full prompt replay.
- Sensitive paths that are neither under `auth/` or `payments/` nor marked `TURN: review|plan` get no floor.
- Configs A and B skip floors on purpose.
- The receipt's pinned baseline is a reprice of the same tokens, not a run of config A.
