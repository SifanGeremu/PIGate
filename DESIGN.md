# Design

Best starts on Nemotron 3 Ultra (lower) and may use OpenAI `gpt-6.2-sol` (higher; policy v5). A pins `gpt-6.2-sol`, B pins Nemotron. The higher tier was Gemini 4 Hydrogen until v4 (`MODEL_POOL.md`). Long notes: `docs/DESIGN-DETAIL.md`.

## Engines and the shared interface

An engine implements `suggest(session) -> {model, effort, confidence}` and nothing else (`plugin/src/core/engines/interface.ts`). `rules` matches keywords and failures. `heuristic` adds a score. Neither calls an LLM. `PIGATE_ENGINE` picks one; the policy does not change. `decide()` (`core/decide.ts`) takes the answer, applies floors after it, then the no-switch rules and the cost estimate.

## Request path

At `turn_start` the plugin builds the session, `engine.suggest()` advises, `decide()` returns stay, switch or failover, `pi.setModel` applies it before Pi binds the call, and one record goes to `traces/<task>.jsonl`. `message_end` adds the reported usage; `agent_end` writes the receipt. 413, 429 and 503 are retried or moved to the other Nemotron route (`failover`, not a switch). Keys live only in `.env`. Event diagram: `docs/DESIGN-DETAIL.md`.

## Levels of routing, and what each gets

1. **Per LLM call.** The engine sees paths, a leading `TURN:` marker, prefix size, cache state, last error and the tool-failure latch; the policy adds floors, latency and the estimates.
2. **Per sub-task.** A child Pi on the higher model gets a built hand-off (see "Sub-task handoff"). Pi's request is not otherwise rewritten.

## Switch cost

From `core/cost.ts`: prefix tokens at the cache-read price if warm, at the input price if cold, switching or compacted; plus a cache-write premium if cold; plus new tokens at input; plus 512 output tokens. A switch is always cold. Post-run (not used in held-out results): a warm cache also turns cold after an idle gap longer than the provider's cache lifetime (`CACHE_LIFETIME_MS`, OpenAI 30 minutes, "to confirm"; the held-out traces used a warm/cold flag only). Each record stores both estimates; the reported tokens are added after the call. Prices: `plugin/src/prices.ts`, detail in `docs/DESIGN-DETAIL.md`. OpenAI spend is reported tokens at list price (computed, not invoiced); Nemotron is $0.

## What a switch loses

Three things, named on every switch record: the prompt cache (the new model starts cold), the earlier model's thinking blocks, and provider session affinity. A sub-task also loses the main session's history. Google's 400 (`thought_signature`) after a switch to Gemini is the loss we saw, so `no-switch-tool-history` guards listed providers (only google now). OpenAI accepted Nemotron's tool call in `evidence/smoke-openai/`, billed cold (34256 cache-write tokens).

## Compaction

Compaction is treated as a cache reset: `decide()` forces cold when `compacted` is true, and a unit test checks the price. Compaction loses the original message text (Pi replaces it with a summary) and resets the cache, so the next call is priced cold. The hooks are written but no real run has compacted.

## When a model change applies

A `setModel` in `turn_start` applies to the call that follows. Test: hermes record 9 reports OpenAI usage after the switch.

## Where a floor can be missed

Floors apply to the engine's answer (`applyFloors`, step 7 of `decideCore()`; order in `docs/RULE_MAP.md`). `switch-back-on-error` runs at step 4, **before** the engine and floors; `guardSwitch()` runs **after** floors and turns a switch into a stay. A review, plan, `auth/` or `payments/` call can then stay on the lower model: (1) `switch-back-on-error`: the first call after a switch errored (`message_end` with `stopReason: error` on a record whose action was `switch`), so the next call goes back; (2) `no-switch-target-failing`: that model is in `failedTargets` and refused as a target; (3) `no-switch-tool-history`: tool calls are in the history and the higher provider is in `tool_history_block_providers`, which is only `google` under v5, so **this guard cannot fire for OpenAI here**; only (1) and (2) can. Call 1 cannot see the task text (`taskTextChars` 0). In `traces/` (157 records) `grep -c '"floor_applied":true'` and the grep for the three rule ids are 0 on all five files, and no record has an `auth/` or `payments/` path or a review/plan turn: no held-out call tested a floor. Post-run: these cases write `floor_missed: true` (marked, not moved).

## Context edits outside sub-tasks

The only one is `agent_before_settle` (`pi/extension.ts`), when the first call after a switch returned a provider error. It adds one `context_edit` (`replacement: null`) for the errored assistant message and `continue: true`, once; a 400 is not retried and the run would end. Context: only that contentless message is dropped. Cache: the model it returns to may still hold its earlier prefix; the plugin cannot see that. Unit-tested only (0 `switch-back-on-error` records).

## Sub-task handoff

A sub-task is a child Pi: `pi --mode json -p --no-session --provider <p> --model <m> --thinking high <spec>` (`pi/escalate.ts`). It sees only the written spec (task text, edited files, last three tool results, last message, one instruction), no parent history, so there is no warm cache and its first call is cold. The parent's request is not rewritten and its cache is untouched; the reply is appended as one message at `turn_end`. Under v5 it never fired.

## Worked estimate: hermes record 9

`traces/nesquena__hermes-webui-330_interface.jsonl`, record 9, `step-up-latency`, Nemotron to `gpt-6.2-sol`. Prefix 28,585 tokens, 512 output assumed. **Stay** (warm Nemotron): 28,585 x $0.08/M = $0.0022868, plus 512 x $2.20/M = $0.0011264, total $0.0034132. **Switch** (cold): 28,585 x $2/M = $0.05717, plus write premium 28,585 x $0.50/M = $0.0142925, plus 512 x $10/M = $0.00512, total $0.0765825. Stay was cheaper by $0.0731693, so a price test would have stayed. It switched anyway because the rule was `step-up-latency` (previous call 25,604 ms against 20,000 ms): that rule skips the price comparison and checks only the $5 ceiling. Staying is priced warm (cache-read rate); switching is always cold (input rate plus the $0.0142925 write premium, 19% of the total). **Reported usage:** input 3, output 75, cacheRead 0, cacheWrite 25,637: 3 x $2/M = $0.000006, 25,637 x $2.50/M = $0.0640925, 75 x $10/M = $0.00075; total $0.0648485 (the record's `reference_usd`). The estimate was about 18% high (prefix 28,585 against 25,637 written; 512 output against 75).
