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

Prices are the 11 Dec 2026 lists in `plugin/src/prices.ts` (higher $1.50/$7.50, cache read $0.075, write $0; lower paid list $0.25/$2.00, cache read $0.10, write $0). A switch is always cold. Compaction sets cold and overrides a stale warm flag. At 33k prefix and 512 output, a warm stay on Gemini is $0.006315 and a cold switch to Nemotron is $0.009274, so the drop does not pay. The same stay after compaction is $0.05334, and the drop can pay. A confident step up at 33k is about $0.053 and is inside the $0.50 budget; at 400k it is about $0.60 and does not pay. Actual spend is stored as $0. After the call, the trace replaces the forecast with the provider's input, output, cache read, and cache write.

A switch loses the prompt cache, thinking blocks, and provider session affinity. Those three strings are on every switch trace. The receipt reprices the reported tokens at Gemini's list price and is labelled an estimate, not a second run.

`/route` prints the last decisions. `/route-off` stays. `agent_end` writes `traces/<task>.receipt.json`.
