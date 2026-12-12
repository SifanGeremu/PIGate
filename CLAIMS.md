# CLAIMS

Confidence is how sure this claim is. None of these reach past the files named. There are no held-out results.

| Claim | Confidence | File |
| --- | --- | --- |
| On 12 Dec 2026 Gemini 4 Hydrogen is stored as $1.50 / $7.50, cache read $0.075, cache write $0. Nemotron has no single list price. The code uses the lowest listed OpenRouter row, $0.158 / $2.20, cache read $0.08. The gap from those rates is 9.493670886075948× input and 3.4090909090909087× output. | 0.7 | `plugin/src/prices.ts`, `tests/prices.test.ts`. Gemini was checked by hand that day from the Google launch post, LiteLLM, and Bifrost. Nemotron's figure changes if another provider row is used. |
| The free routes are recorded as actual spend $0. | 0.7 | `plugin/src/prices.ts` `actualUsd`. This is what the code writes. It is not a provider invoice from this repo. |
| A floor is applied after the engine, and task text cannot lower it. A broken floor key selects the higher model. | 0.9 | `tests/decide.test.ts`, `plugin/src/core/policy.ts` |
| The two engines share one interface and are swapped without editing the policy. | 0.9 | `tests/decide.test.ts`, `plugin/src/core/engines/interface.ts` |
| At 33k tokens and 512 output, a warm Gemini stay ($0.006315) is cheaper than a cold Nemotron switch ($0.0063404). Compaction prices that stay at $0.05334. | 0.9 | `tests/cost.test.ts`, `tests/decide.test.ts`. This is the formula, not a provider bill. |
| A single tool failure does not step down in Best when the cold drop would be cheaper. The adapter also treats a non-zero exit code as a failure when `isError` is missing. | 0.8 | `tests/decide.test.ts`, `tests/signals.test.ts`. This is not shown in a live trace here. |
| `RESULTS.md` is produced only by `scripts/gen-results.ts`. Its main cost column is list-price cost, labelled computed, not paid, with actual spend beside it. The script refuses a price gap under 3×, a missing id, an extra id, or a Best trace without an outcome. | 0.9 | `tests/results.test.ts`, `tests/prices.test.ts`, `plugin/src/results.ts` |
| `setModel` during `turn_start` changes the model for that turn's request on Pi 1.9.1 for this pair. | 0.3 | Not retested here. The 9 Dec 2026 probe saw it on Pi 1.8.0 for two Gemini models over RPC. |
| After the first tool call, a policy floor can be unreachable in the main session: a step up to the other provider is refused for every rule, floors included, so the main session stays on the lower model. A sub-task can do part of the work on the higher model, but that does not move the main session. | 0.9 | `tests/decide.test.ts` ("with tool calls in the history, every step up to the other provider is refused", floor case). It says nothing about how often this happens in real tasks. |
| The plugin starts a Gemini sub-task by itself when `step-up-floor` or `step-up-engine` is refused for tool history, adds one message with its reply, adds no tool, and logs its real token counts in one trace record. | 0.4 | `tests/escalate.test.ts`, `tests/handoff.test.ts`. Fake Pi and fake child only. No real run has shown it. |

No claim says Best beats A or B. That comparison does not exist yet.
