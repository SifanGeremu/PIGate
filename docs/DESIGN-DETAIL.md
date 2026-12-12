# Design detail (long form)

The two-page `DESIGN.md` is the submission copy. This file keeps the longer notes it points to: the Gemini 400, the sub-task path, and the limits read on 12 Dec 2026.

Best starts on Nemotron 3 Ultra (`openrouter`, `:free`) and may move to Gemini 4 Hydrogen (`google`, direct). A and B pin one model. Engines advise. `decide()` applies this file's policy. The two engines share `suggest(session) → {model, effort, confidence}` and do not import the policy, so `PIGATE_ENGINE=rules|heuristic` swaps them with no policy change. `rules` matches keywords and failures. `heuristic` adds a score. Neither calls an LLM.

`turn_start` builds a session (paths, a leading `TURN:` marker, prefix size, cache, last error) and calls `decide()`. A switch uses `pi.setModel()` there, before Pi binds that turn's provider client. `before_provider_request` does not change the model. The only payload edit is a line `SUBTASK: ...`, appended to the last user message when that content is plain text. On Pi 1.8.0, an RPC `set_model` applied to the next prompt in the same process (interim probe, 9 Dec 2026, a different model pair). This repo has not repeated that check on Pi 1.9.1 across these two providers. A failed `setModel` stays and is logged as `stay-on-error`.

Levels: one decision per model turn, from the session above. The engine does not see prices, floors, or rule ids. The policy then sees the suggestion plus path floors, the error latch, latency, and the two estimates. Sub-task text is marked, not routed on its own.

Stay vs switch, from `plugin/src/core/cost.ts`:

```
prefix rate = cache read per token           if warm and not compacted
            = input per token                if cold, a switch, or compacted
write premium = cache-write per token        if cold, else 0
estimate = prefix × prefix rate
         + prefix × write premium
         + new tokens × input
         + 512 × output
```

Prices were checked by hand on 2026-12-12 (same figures as the 11 Dec check) and stored in `plugin/src/prices.ts`. Gemini 4 Hydrogen is input $1.50, output $7.50, cache read $0.075, cache write $0 per 1M tokens. That row was verified from the Google launch post, LiteLLM, and Bifrost. Sources: https://models.litellm.ai/models/gemini-4-hydrogen and https://www.getmaxim.ai/bifrost/llm-cost-calculator/model/gemini-4-hydrogen. Nemotron 3 Ultra has no single list price. The estimator uses the lowest listed OpenRouter provider row: input $0.158, output $2.20, cache read $0.08, cache-write premium $0. Source: https://openrouter.ai/nvidia/nemotron-3-ultra-550b-a55b. The Pi catalog, not used for the estimate, lists input $0.60, output $2.40, cache read $0.12, cache write $0 (https://pi.dev/models/openrouter/nvidia-nemotron-3-ultra-550b-a55b). A switch is always cold. Compaction sets cold and overrides a stale warm flag. At 33k prefix and 512 output, a warm stay on Gemini is $0.006315 and a cold switch to Nemotron is $0.0063404, so the drop does not pay. The same stay after compaction is $0.05334, and the drop can pay. A confident step up at 33k is $0.05334 and is inside the $0.50 budget. At 400k it is $0.60384 and does not pay. Actual spend is stored as $0. After the call, the trace replaces the forecast with the provider's input, output, cache read, and cache write.

A switch loses the prompt cache, thinking blocks, and provider session affinity. Those three strings are on every switch trace. The receipt reprices the reported tokens at Gemini's list price and is labelled an estimate, not a second run.

`/route` prints the last decisions. `/route-off` stays. `agent_end` writes `traces/<task>.receipt.json`.

## When a model change applies, and what it loses

A model change made in `turn_start` applies to the call that follows it, not to a later one. Seen once, on the `ASPP__pelita-863` smoke (below): the switch record is turn 4, `agent/pi.txt` shows `thinking_level_changed`, and the very next assistant message is `google` / `gemini-4-hydrogen`. It was not seen again in the `jsonpickle__jsonpickle-588` smoke, because that run never switched. The switch back after an error uses the same call, and has not been seen in Pi yet.

A switch loses three things the plugin names on every switch trace: the prompt cache (the new model starts cold), the earlier model's thinking blocks, and the provider's session affinity. The first two come from Pi's own message conversion. In Pi 1.9.1 `transformMessages` keeps a thinking block only when the earlier message came from the same provider, api and model, and it removes a tool call's `thoughtSignature` when the model differs. Reasoning text from another model is therefore not replayed, and Gemini cannot accept the tool calls without a signature. That second loss is the 400 in the section further down.

Compaction was not observed. Neither smoke has a compaction event in `agent/pi.txt`, and every trace record has `compacted` false. The largest prefix seen was 56,289 tokens (`jsonpickle__jsonpickle-588`). The hooks `session_before_compact`, `session_compact`, and the compaction-entry check are written but unproven, and no cache-reset record has been written by a real run. Treat a compaction as a cold cache anyway, as the estimator does.

## Smoke on 11 Dec 2026

Tuning task `ASPP__pelita-863`. Harbor's name for it is `swe-rebench/ASPP__pelita-863`. It is not one of the five ids in `HELDOUT.md`. Harbor 0.28.0, agent `pi`, Pi 1.9.1. The job exited 0. `verifier/reward.txt` is `1`.

The plugin loaded. `smoke-traces/ASPP__pelita-863.jsonl` has five records. The first is turn 0, action `stay`, model `nvidia/nemotron-3-ultra-550b-a55b:free`, rule `no-switch-same`, engine `rules`.

A model change was applied on the next call. Turn 4 is action `switch` to `gemini-4-hydrogen`, effort `high`, rule `step-up-engine`. `agent/pi.txt` then has `thinking_level_changed` level `high`, and the next assistant message is `provider` `google`, `model` `gemini-4-hydrogen`. That message's `stopReason` is `error`. Google returned 400: a function call is missing a `thought_signature`. Usage on that message, and on the switch record, is input 0, output 0, cache read 0, cache write 0. `agent_end` has `willRetry` false.

Compaction did not run. `pi.txt` has no compaction event. Every trace record has `compacted` false. This run did not write a cache-reset record.

The prices in this file are the numbers in `plugin/src/prices.ts`. They were not checked against the live pages during this smoke.

## The Gemini 400 after Nemotron tool calls

Google answers 400, "Function call is missing a thought_signature", when a request replays a tool call that Gemini did not write. Pi 1.9.1 does not add one. This was checked in the 1.9.1 package (`npm pack @earendil-works/pi-coding-agent@1.9.1`, read, not run). For the `google` provider the API is `google-generative-ai`. Its message converter keeps a signature only when the earlier message came from the same provider and the same model, and drops it otherwise (`transformMessages` deletes `thoughtSignature` on a different model, and `resolveThoughtSignature` returns nothing). It does not add a placeholder.

A supported fix exists on Google's side. Google documents a dummy value, `skip_thought_signature_validator`, for tool calls the API did not produce. The Google AI page says to use it when "transferring a trace from a different model that does not include thought signatures" (https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures, FAQ). The Google Cloud page says the same and calls it "a last resort as it will negatively impact model performance" (https://docs.cloud.google.com/gemini/platform/models/capabilities/thinking/thought-signatures). Both are for Gemini 3 and later.

Pi does not use it on this path. Pi once did, and removed it after Vertex rejected the value on a later parallel call (https://github.com/earendil-works/pi/issues/4032, fixed by "only replay valid same-provider/same-model thought signatures"). A request to bring it back for Gemini 3/4 was closed with the label `no-action` (https://github.com/earendil-works/pi/issues/11447). The Claude-to-Gemini 4 report on Vertex is open (https://github.com/earendil-works/pi/issues/12420), and no Pi 1.9.1 changelog line fixes it. The only place Pi 1.9.1 does send the placeholder is its `google-interactions` API, used by the `google-ai-ultra` provider, which signs in with a Google account and does not take the API key this repo uses. That route is not used here. Whether a custom `models.json` entry could point the API-key provider at `google-interactions` is not documented in Pi's `models-configuration.md`, so this repo does not claim it works.

So the only fix is to add the placeholder to the request, and the project rule is not to rewrite Pi's request. The plugin instead keeps the tool history away from Gemini. It refuses a step up to another provider once the history has a tool call, it sends escalations as a sub-task from a fresh context, and it goes back to the previous model if the first call after a switch fails anyway. See `POLICY.md`.

## How a sub-task starts, and what it does to Pi's request

Pi 1.9.1 lets an extension add a tool with `registerTool`. A tool added that way puts a line in the `<tools>` list and a bullet in the `<rules>` list of the system prompt, and a declaration in the provider's tools array (`docs/extensions.md`, the `promptSnippet` and `promptGuidelines` paragraphs). Both sit at the very start of the request, so the first version of `escalate` did change the start of Pi's request. It was registered before the first call, so it was the same on every call of one session and did not break that session's cache. It did make Best's start different from A's and B's by the size of that text, so a prefix cache that a provider shares between sessions would not match. The tool is removed.

The sub-task now starts from the plugin. Pi's `turn_end` hook runs after the turn's tool results are saved and before the next request. It may add a `custom_message` entry and ask for one more request (`continue: true`). At `turn_start` the plugin notes when a step up was refused for tool history. At `turn_end` it asks the policy, builds the hand-off text in code, runs the child Pi, and returns the child's reply as one new message at the end of the history. The start of the request (system prompt, tool list, earlier messages) is unchanged, so the cache for the parent's prefix is kept. The new message is the only change, and it is part of the sub-task path. This is read from Pi's docs and the fake-Pi tests. It has not yet been seen in a real run (see `KNOWN_GAPS.md`).

## Limits read on 12 Dec 2026

OpenRouter (https://openrouter.ai/docs/api/reference/limits). For `:free` ids: 20 requests a minute, and 50 a day with under 10 credits bought, or 1000 a day with at least 10 (the higher tier starts at 9 credits). The UTC day resets at 00:00 UTC. Extra keys do not raise it. My key, read from `GET /api/v1/key` at 09:50 UTC: free-model requests used 55, limit 50, remaining 0; `GET /api/v1/credits`: 0 credits bought. Smoke 2's trace has 61 records, 6 of them provider errors, so 55 successful calls, the same as the counter.

Google (https://ai.google.dev/gemini-api/docs/rate-limits). Limits are per project, not per key; the daily quota resets at midnight Pacific. The page lists no requests-per-minute, tokens-per-minute or requests-per-day numbers for Gemini 4 Hydrogen. It says they are shown in AI Studio for the signed-in project. I cannot sign in there, so my real Gemini limits are not read (see `KNOWN_GAPS.md`).

Held-out arithmetic, using smoke 2's 61 calls as the only guide (one run, so a rough guide and not a forecast): B on 5 ids and Best on 5 ids is 10 runs on Nemotron, about 610 requests. A runs on Gemini and does not use OpenRouter, and neither do sub-tasks. At 50 a day that is 13 UTC days (610 / 50 = 12.2, rounded up). At 1000 a day it fits in one UTC day with about 390 requests of room, and needs the runs to stay under 20 a minute. Smoke 2's busiest minute had 9 calls, counted from the `turn_start` timestamps in its trace.



## Moved from DESIGN.md (12 Dec 2026, to keep DESIGN.md within two pages)

### Prices

Prices are in `plugin/src/prices.ts`, checked on 12 Dec 2026. `gpt-6.2-sol` (OpenAI's pricing page): $2.00 in, $10.00 out, $0.10 cache read, and a cache-write premium of $0.50 on top of input, per million tokens. Nemotron has no single list price; the code uses the lowest listed OpenRouter row, $0.158 in, $2.20 out, $0.08 cache read. Actual spend is $0 on the Nemotron routes; for OpenAI it is the provider-reported tokens at list price (the response has no dollars), recorded per call; the reference cost is computed, not paid. Pi's `usage.input` already leaves out cached tokens; Harbor's `n_input_tokens` includes them, and the importer subtracts them.

### ### Replay, tokens, keys

Every decision is one line in `traces/<task>.jsonl` (`core/types.ts` fields): engine input and output, rule, floor, action, estimates, losses, reported usage, outcome, reference cost, key slot, route. There is no replay script: a record can be read back by hand (its engine input, rule and estimates are all there), but re-running `decide()` from a record is not built, and the record does not carry the policy version (both are in `KNOWN_GAPS.md`). `tests/traces.test.ts` checks that every field is present. Reference cost per call is `core/listPrice.ts`; the receipt sums it and also reprices the same tokens at the higher model's price (labelled an estimate, not a run of A). Keys live only in `.env`. Harbor gets `--ae 'KEY=${KEY}'` templates, so the config stores `${KEY}`. `npm run check-keys` scans `runs/`, `traces/`, `evidence/` for key shapes, and it ran clean after every run.

### What a real run showed (tuning ids only; these used Gemini as the higher tier)

- `fabfuel__circuitbreaker-67`, with the test-only `tuning-force-step-up` engine: NVIDIA worked inside Pi in Docker. The plugin started two sub-tasks on Gemini by itself and appended their replies (`customType: pigate-subtask`). The first child used 103,413 input, 269,078 cache-read and 16,422 output tokens across its calls. The second hit Google's free-tier 429 (5 requests a minute per model). Verifier reward 0.
- That 429 and the 20-a-day quota are why Gemini was dropped. Nemotron calls are now spaced instead (`PIGATE_NEMOTRON_RPM=12`).


## Moved from DESIGN.md (12 Dec 2026, to keep DESIGN.md within two pages)

### Request path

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


### When a model change applies

A `setModel` in `turn_start` applies to the call that follows. Seen in the `ASPP__pelita-863` smoke: record turn 4 is the switch, and the next assistant message is `google` / `gemini-4-hydrogen` (`evidence/smoke/ASPP__pelita-863/trace.jsonl`). In the `fabfuel__circuitbreaker-67` smoke the route move to NVIDIA was applied in the same way: records after the failover record carry `route: nvidia` and real NVIDIA token counts. Tests: `tests/routes.test.ts`, `tests/extension.test.ts` (fake Pi). The Nemotron-to-OpenAI switch was seen in the smoke in `evidence/smoke-openai/`: call 2 is `openai/gpt-6.2-sol`.


### What a switch loses

Three things, named on every switch record: the prompt cache (the new model starts cold), the earlier model's thinking blocks, and provider session affinity. A sub-task loses the main session's history. The 11 Dec smoke on `ASPP__pelita-863` showed a real loss: after a Nemotron-to-Gemini switch Google answered 400 (function call missing a `thought_signature`). The plugin does not add a signature, because that rewrites Pi's request, so `no-switch-tool-history` refuses a step up to a listed provider (now only google) after a tool call and uses a sub-task. OpenAI is not listed: `evidence/smoke-openai/` shows `gpt-6.2-sol` accepts Nemotron's tool call, and that first call was billed cold (34256 cache-write tokens).


### Switch cost

From `core/cost.ts`: prefix tokens at the cache-read price if the session is warm, at the input price if cold, switching, or compacted; plus a cache-write premium if cold; plus new tokens at input; plus 512 output tokens. A switch is always cold. The decision record stores the stay estimate, the switch estimate, and the prefix size; after the call, the provider's reported tokens are added to the same record. Prices are in `plugin/src/prices.ts` (checked 12 Dec 2026; the figures are in `docs/DESIGN-DETAIL.md`). Actual spend is $0 on the Nemotron routes; for OpenAI it is provider-reported tokens at list price, so it is computed, not invoiced.


