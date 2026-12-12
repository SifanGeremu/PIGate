# Design

Best starts on Nemotron 3 Ultra (lower) and may use OpenAI `gpt-6.2-sol` (higher; policy v5). A pins `gpt-6.2-sol`, B pins Nemotron. The higher tier was Gemini 4 Hydrogen until v4 (`MODEL_POOL.md`). Long notes: `docs/DESIGN-DETAIL.md`.

## Engines and the shared interface

An engine implements `suggest(session) -> {model, effort, confidence}` and nothing else (`plugin/src/core/engines/interface.ts`). `rules` matches keywords and failures. `heuristic` adds a score. Neither calls an LLM. `PIGATE_ENGINE` picks one; the policy does not change. `decide()` (`core/decide.ts`) takes the answer, applies floors after it, then the no-switch rules and the cost estimate.

## Request path

Harbor runs Pi 1.9.1 with the plugin. At `turn_start` the plugin builds the session, `engine.suggest()` advises, `decide()` returns stay, switch or failover, `pi.setModel` applies it before Pi binds the call, and one JSONL decision record goes to `traces/<task>.jsonl`. Keys live only in `.env`. After the call, `message_end` stores the reported usage on that record; `agent_end` writes the receipt. Provider errors (413, 429, 503) are retried or moved to the other Nemotron route (`action: failover`, not a switch).

## Levels of routing, and what each gets

1. **Per LLM call.** The engine gets paths touched, a leading `TURN:` marker, prefix size, cache state, last error, tool-failure latch. The policy also gets floors, latency, and the stay/switch estimates.
2. **Per sub-task.** A child Pi on the higher model gets a hand-off built in code (see "Sub-task handoff"). Pi's request is not otherwise rewritten.

## Switch cost

From `core/cost.ts`: prefix tokens at the cache-read price if warm, at the input price if cold, switching or compacted; plus a cache-write premium if cold; plus new tokens at input; plus 512 output tokens. A switch is always cold. Post-run (not used in held-out results): a warm cache also turns cold after an idle gap longer than the provider's cache lifetime (`CACHE_LIFETIME_MS`, OpenAI 30 minutes, "to confirm"; the held-out traces used a warm/cold flag only). Each record stores both estimates; the reported tokens are added after the call. Prices (`plugin/src/prices.ts`, checked 12 Dec 2026) are in `docs/DESIGN-DETAIL.md`. Spend on Nemotron is $0; for OpenAI it is reported tokens at list price (computed, not invoiced).

## What a switch loses

Three things, named on every switch record: the prompt cache (the new model starts cold), the earlier model's thinking blocks, and provider session affinity. A sub-task also loses the main session's history. Google's 400 (`thought_signature`) after a Nemotron-to-Gemini switch is the loss we actually saw, so `no-switch-tool-history` refuses a step up to a listed provider (now only google) after a tool call. OpenAI is not listed: `evidence/smoke-openai/` shows it accepts Nemotron's tool call, and that first call was billed cold (34256 cache-write tokens).

## Compaction

Compaction is treated as a cache reset: `decide()` forces cold when `compacted` is true, and a unit test checks the price. The hooks are written but no real run has compacted.

## When a model change applies

A `setModel` in `turn_start` applies to the call that follows. Test result: hermes record 9 (Nemotron to `gpt-6.2-sol`) reports OpenAI usage; so does `evidence/smoke-openai/`.

## Where a floor can be missed

Floors apply to the engine's answer (`applyFloors`, step 7 of `decideCore()`; order in `docs/RULE_MAP.md`). Two things sit outside it: `switch-back-on-error` runs at step 4, **before** the engine and `applyFloors`; `guardSwitch()` runs **after** floors and turns a switch into a stay. A review, plan, `auth/` or `payments/` call can therefore run on the lower model when (1) the first call after a step up failed and the plugin goes back; (2) the higher model failed its first call earlier, so `no-switch-target-failing`; (3) tool calls are in the history and the higher provider is in `tool_history_block_providers` (only `google` under v5, not OpenAI); (4) it is call 1, where the task text is not read yet (`taskTextChars` 0). A and B skip floors on purpose. In `traces/` (157 records) `grep -c '"floor_applied":true'` is 0 on all five files, `grep -c 'switch-back-on-error\|no-switch-tool-history\|no-switch-target-failing'` is 0, and no record has an `auth/` or `payments/` path or a review/plan turn. No held-out call tested a floor. Post-run, not used in held-out results: these cases now write `floor_missed: true` to the trace (the call is marked, not moved); `agent_before_settle` now writes its own trace record.

## Context edits outside sub-tasks

The only one is `agent_before_settle` (`pi/extension.ts`), and only when the first call after a switch returned a provider error. It adds one `context_edit` (`replacement: null`) for the errored assistant message and `continue: true`, once, because a 400 is not retried and the run would end. Context: only that contentless message is dropped; the prefix is as before the failed call. Cache: the model it returns to may still hold its earlier prefix; the plugin cannot see that. Unit-tested with a fake Pi only (0 `switch-back-on-error` records in `traces/`).

## Sub-task handoff

A sub-task is a child Pi: `pi --mode json -p --no-session --provider <p> --model <m> --thinking high <spec>` (`pi/escalate.ts`). It sees only the written spec (task text, edited files, last three tool results, last message, one instruction), no parent history, so there is no warm cache and its first call is cold. The parent's request is not rewritten and its cache is untouched; the reply is appended as one message at `turn_end`. Under v5 it never fired.

## Worked estimate: hermes record 9

`traces/nesquena__hermes-webui-330_interface.jsonl`, record 9, `step-up-latency`, Nemotron to `gpt-6.2-sol`. Prefix 28,585 tokens, 512 output assumed. **Stay** (warm Nemotron): 28,585 x $0.08/M = $0.0022868, plus 512 x $2.20/M = $0.0011264, total $0.0034132. **Switch** (cold): 28,585 x $2/M = $0.05717, plus write premium 28,585 x $0.50/M = $0.0142925, plus 512 x $10/M = $0.00512, total $0.0765825. It switched on latency (25,604 ms against 20,000 ms), not price. **Reported usage:** input 3, output 75, cacheRead 0, cacheWrite 25,637: 3 x $2/M = $0.000006, 25,637 x $2.50/M = $0.0640925, 75 x $10/M = $0.00075; total $0.0648485 (the record's `reference_usd`). The estimate was about 18% high: 28,585 prefix tokens against 25,637 written, 512 output tokens against 75.
