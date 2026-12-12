# Design

Best starts on Nemotron 3 Ultra (lower tier) and may use OpenAI `gpt-6.2-sol` (higher tier; policy v5). A pins `gpt-6.2-sol`. B pins Nemotron. The higher tier was Gemini 4 Hydrogen until policy v4; it was dropped because its free quota (20 requests a day) meant A could not run (`MODEL_POOL.md`). Long notes: `docs/DESIGN-DETAIL.md`. Every figure is from a file in this repo.

## Engines and the shared interface

An engine implements `suggest(session) -> {model, effort, confidence}` and nothing else (`plugin/src/core/engines/interface.ts`). `rules` matches keywords and failures. `heuristic` adds a score. Neither calls an LLM. `PIGATE_ENGINE` picks one; the policy does not change. An engine cannot see prices, floors, or rule ids. `decide()` (`core/decide.ts`) takes the answer, applies floors after it, then the no-switch rules and the cost estimate. `tests/decide.test.ts` runs both engines through the same `decide()` and policy.

## Request path

```
Harbor -> Pi 1.9.1 loop
  turn_start         plugin builds the session, engine.suggest(), decide() -> stay | switch | failover
                     switch: pi.setModel(...) here, before Pi binds this call's client
                     writes one JSONL decision record (engine in/out, rule, stay/switch estimate)
  before_provider_request   only waits (Nemotron routes: >= 5 s apart, left out of latency); adds a SUBTASK line to a sub-task spec, nothing else
  provider call      OpenRouter :free | NVIDIA | OpenAI
  after_provider_response   2xx: clear error state
                     413: other Nemotron route at once
                     429: wait 250 ms, 500 ms, next key, then other route
                     503: 200 ms, 400 ms, next key, then other route
                     both routes failed: step-up-failure (refused after the first tool call)
  message_end        usage {input, output, cacheRead, cacheWrite} stored on the record; reference cost computed from it
  turn_end           a step up refused for tool history (only for providers in `tool_history_block_providers`, currently google) starts a child Pi on the higher model; its reply is one appended message
  agent_end          receipt (labelled estimate) written to traces/<id>.receipt.json
```

Moving between the two Nemotron routes (OpenRouter `:free`, NVIDIA's own API) is `action: failover`, rule `provider-failover`. It is not a switch and the receipt does not count it. Both routes share one reference price. A run starts on NVIDIA when OpenRouter's `/api/v1/key` reports fewer free requests than the estimated run needs (61, from smoke 2).

## Levels of routing, and what each gets

1. **Per LLM call.** The engine gets paths touched, a leading `TURN:` marker, prefix size, cache state, last error, tool-failure latch. The policy also gets floors, latency, and the stay/switch estimates.
2. **Per sub-task.** A child Pi on the higher model gets a hand-off built in code: the task text (6,000 characters), edited files, the last three tool results (2,500 characters each), the last message (1,000), one instruction. It gets no earlier history. Pi's request is not otherwise rewritten.

## Switch cost

From `core/cost.ts`: prefix tokens at the cache-read price if the session is warm, at the input price if cold, switching, or compacted; plus a cache-write premium if cold; plus new tokens at input; plus 512 output tokens. A switch is always cold. The decision record stores the stay estimate, the switch estimate, and the prefix size; after the call, the provider's reported tokens are added to the same record. Prices are in `plugin/src/prices.ts` (checked 12 Dec 2026; the figures are in `docs/DESIGN-DETAIL.md`). Actual spend is $0 on the Nemotron routes; for OpenAI it is provider-reported tokens at list price, so it is computed, not invoiced.

## What a switch loses

Three things, named on every switch record: the prompt cache (the new model starts cold), the earlier model's thinking blocks, and provider session affinity. A sub-task loses the main session's history. The 11 Dec smoke on `ASPP__pelita-863` showed a real loss: after a Nemotron-to-Gemini switch Google answered 400 (function call missing a `thought_signature`). The plugin does not add a signature, because that rewrites Pi's request, so `no-switch-tool-history` refuses a step up to a listed provider (now only google) after a tool call and uses a sub-task. OpenAI is not listed: `evidence/smoke-openai/` shows `gpt-6.2-sol` accepts Nemotron's tool call, and that first call was billed cold (34256 cache-write tokens).

## Compaction

Compaction is treated as a cache reset: `decide()` forces cold when `compacted` is true, and a unit test checks the price. The hooks (`session_before_compact`, `session_compact`, a new compaction entry) are written but no real run has compacted, so no cache-reset record from a real run exists.

## When a model change applies

A `setModel` in `turn_start` applies to the call that follows. Seen in the `ASPP__pelita-863` smoke: record turn 4 is the switch, and the next assistant message is `google` / `gemini-4-hydrogen` (`evidence/smoke/ASPP__pelita-863/trace.jsonl`). In the `fabfuel__circuitbreaker-67` smoke the route move to NVIDIA was applied in the same way: records after the failover record carry `route: nvidia` and real NVIDIA token counts. Tests: `tests/routes.test.ts`, `tests/extension.test.ts` (fake Pi). The Nemotron-to-OpenAI switch was seen in the smoke in `evidence/smoke-openai/`: call 2 is `openai/gpt-6.2-sol`.

## Traces and keys

Every decision is one line in `traces/<task>.jsonl`: engine input and output, rule, floor, action, both estimates, losses, reported usage, outcome, reference cost, key slot, route. Keys live only in `.env`; Harbor gets `${KEY}` templates, and `npm run check-keys` scans the run folders. Replay is not built. The rest, and the tuning-id runs, are in `docs/DESIGN-DETAIL.md`.
