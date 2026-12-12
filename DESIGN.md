# Design

Best starts on Nemotron 3 Ultra (lower tier) and may use Gemini 4 Hydrogen (higher tier). A pins Gemini. B pins Nemotron. Long notes: `docs/DESIGN-DETAIL.md`. Every figure below is from a file in this repo.

## Engines and the shared interface

An engine implements `suggest(session) -> {model, effort, confidence}` and nothing else (`plugin/src/core/engines/interface.ts`). `rules` matches keywords and failures. `heuristic` adds a score. Neither calls an LLM. `PIGATE_ENGINE` picks one; the policy does not change. An engine cannot see prices, floors, or rule ids. `decide()` (`core/decide.ts`) takes the answer, applies floors after it, then the no-switch rules and the cost estimate. `tests/decide.test.ts` runs both engines through the same `decide()` and policy.

## Request path

```
Harbor -> Pi 1.9.1 loop
  turn_start         plugin builds the session, engine.suggest(), decide() -> stay | switch | failover
                     switch: pi.setModel(...) here, before Pi binds this call's client
                     writes one JSONL decision record (engine in/out, rule, stay/switch estimate)
  before_provider_request   only waits (Gemini: >= 15 s apart); adds a SUBTASK line to a sub-task spec, nothing else
  provider call      OpenRouter :free | NVIDIA | Google
  after_provider_response   2xx: clear error state
                     413: other Nemotron route at once
                     429: wait 250 ms, 500 ms, next key, then other route
                     503: 200 ms, 400 ms, next key, then other route
                     both routes failed: step-up-failure (refused after the first tool call)
  message_end        usage {input, output, cacheRead, cacheWrite} stored on the record; reference cost computed from it
  turn_end           a step up refused for tool history starts a child Pi on Gemini; its reply is one appended message
  agent_end          receipt (labelled estimate) written to traces/<id>.receipt.json
```

Moving between the two Nemotron routes (OpenRouter `:free`, NVIDIA's own API) is `action: failover`, rule `provider-failover`. It is not a switch and the receipt does not count it. Both routes share one reference price. A run starts on NVIDIA when OpenRouter's `/api/v1/key` reports fewer free requests than the estimated run needs (61, from smoke 2).

## Levels of routing, and what each gets

1. **Per LLM call.** The engine gets paths touched, a leading `TURN:` marker, prefix size, cache state, last error, tool-failure latch. The policy also gets floors, latency, and the stay/switch estimates.
2. **Per sub-task.** A child Pi on Gemini gets a hand-off built in code: the task text (6,000 characters), edited files, the last three tool results (2,500 characters each), the last message (1,000), one instruction. It gets no earlier history. Pi's request is not otherwise rewritten.

## Switch cost

From `core/cost.ts`: prefix tokens at the cache-read price if the session is warm, at the input price if cold, switching, or compacted; plus a cache-write premium if cold; plus new tokens at input; plus 512 output tokens. A switch is always cold. The decision record stores the stay estimate, the switch estimate, and the prefix size; after the call, the provider's reported tokens are added to the same record. Prices are in `plugin/src/prices.ts`, checked by hand on 12 Dec 2026. Gemini: $1.50 in, $7.50 out, $0.075 cache read per million tokens. Nemotron has no single list price; the code uses the lowest listed OpenRouter row, $0.158 in, $2.20 out, $0.08 cache read. Actual spend is $0 on the free routes; the reference cost is computed, not paid. Pi's `usage.input` already leaves out cached tokens; Harbor's `n_input_tokens` includes them, and the importer subtracts them.

## What a switch loses

Three things, named on every switch record: the prompt cache (the new model starts cold), the earlier model's thinking blocks, and provider session affinity. A sub-task loses the main session's history (`main_session_history`). The 11 Dec smoke on `ASPP__pelita-863` shows a loss: after a Nemotron-to-Gemini switch, Google answered 400 "function call missing a thought_signature" and the agent stopped. The plugin does not add a signature, because that rewrites Pi's request. It refuses a step up to another provider once the history has a tool call (`no-switch-tool-history`) and uses a sub-task instead. See `KNOWN_GAPS.md` for what that costs.

## Compaction

Compaction is treated as a cache reset: `decide()` forces cold when `compacted` is true, and a unit test checks the price. The hooks (`session_before_compact`, `session_compact`, a new compaction entry) are written but no real run has compacted, so no cache-reset record from a real run exists.

## When a model change applies

A `setModel` in `turn_start` applies to the call that follows. Seen in the `ASPP__pelita-863` smoke: record turn 4 is the switch, and the next assistant message is `google` / `gemini-4-hydrogen` (`evidence/smoke/ASPP__pelita-863/trace.jsonl`). In the `fabfuel__circuitbreaker-67` smoke the route move to NVIDIA was applied in the same way: records after the failover record carry `route: nvidia` and real NVIDIA token counts. Tests: `tests/routes.test.ts`, `tests/extension.test.ts` with a fake Pi.

## Replay, tokens, keys

Every decision is one line in `traces/<task>.jsonl` (`core/types.ts` fields): engine input and output, rule, floor, action, estimates, losses, reported usage, outcome, reference cost, key slot, route. There is no replay script: a record can be read back by hand (its engine input, rule and estimates are all there), but re-running `decide()` from a record is not built, and the record does not carry the policy version (both are in `KNOWN_GAPS.md`). `tests/traces.test.ts` checks that every field is present. Reference cost per call is `core/listPrice.ts`; the receipt sums it and also reprices the same tokens at Gemini's price (labelled an estimate, not a run of A). Keys live only in `.env`. Harbor gets `--ae 'KEY=${KEY}'` templates, so the config stores `${KEY}`. `npm run check-keys` scans `runs/`, `traces/`, `evidence/` for key shapes, and it ran clean after every run.

## What a real run showed (tuning ids only)

- `fabfuel__circuitbreaker-67`, with the test-only `tuning-force-step-up` engine: NVIDIA worked inside Pi in Docker. The plugin started two sub-tasks on Gemini by itself and appended their replies (`customType: pigate-subtask`). The first child used 103,413 input, 269,078 cache-read and 16,422 output tokens across its calls. The second hit Google's free-tier 429 (5 requests a minute per model). Verifier reward 0.
- That 429 is why Gemini calls are now spaced (`PIGATE_GEMINI_RPM=4`).
