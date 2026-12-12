# Design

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

Prices were checked by hand on 2026-12-11 and stored in `plugin/src/prices.ts`. Gemini 4 Hydrogen is input $1.50, output $7.50, cache read $0.075, cache write $0 per 1M tokens. That row was verified from the Google launch post, LiteLLM, and Bifrost. Sources: https://models.litellm.ai/models/gemini-4-hydrogen and https://www.getmaxim.ai/bifrost/llm-cost-calculator/model/gemini-4-hydrogen. Nemotron 3 Ultra has no single list price. The estimator uses the lowest listed OpenRouter provider row: input $0.158, output $2.20, cache read $0.08, cache-write premium $0. Source: https://openrouter.ai/nvidia/nemotron-3-ultra-550b-a55b. The Pi catalog, not used for the estimate, lists input $0.60, output $2.40, cache read $0.12, cache write $0 (https://pi.dev/models/openrouter/nvidia-nemotron-3-ultra-550b-a55b). A switch is always cold. Compaction sets cold and overrides a stale warm flag. At 33k prefix and 512 output, a warm stay on Gemini is $0.006315 and a cold switch to Nemotron is $0.0063404, so the drop does not pay. The same stay after compaction is $0.05334, and the drop can pay. A confident step up at 33k is $0.05334 and is inside the $0.50 budget. At 400k it is $0.60384 and does not pay. Actual spend is stored as $0. After the call, the trace replaces the forecast with the provider's input, output, cache read, and cache write.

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
