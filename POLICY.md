# Routing policy

Version **5**. The machine copy is `plugin/policy.yaml`. This page says the same thing in plain language. If they disagree, the tests fail.

## Models

Two models, two providers (OpenAI and Nemotron). Policy v4 and earlier used Gemini 4 Hydrogen as the higher tier; it was dropped because its free quota is 20 requests a day. See `MODEL_POOL.md`.

| Tier | Who answers | Provider | Model id |
| --- | --- | --- | --- |
| Higher | Config A, and Best when a rule below says so | OpenAI API, direct | `gpt-6.2-sol` |
| Lower | Config B, and Best at the start of a task | OpenRouter free route, or NVIDIA's own API (see below) | `nvidia/nemotron-3-ultra-550b-a55b:free` or `nvidia/nemotron-3-ultra-550b-a55b` |

Reference prices were checked on **2026-12-12**. Higher (`gpt-6.2-sol`, OpenAI's pricing page, standard) is $2.00 in, $0.10 cached in and $10.00 out per million tokens. Lower has no single list price. The router uses the lowest listed OpenRouter provider row: $0.158 in, $0.08 cache read and $2.20 out. That is 12.658227848101266× on input and 4.545454545454545× on output (needs 3× on both). The Nemotron routes cost $0 here. OpenAI is paid, and its response has token counts, not dollars, so `actual_usd` for OpenAI calls is the provider-reported tokens at list price.

Cache-write premium is $0.50 per million for the higher tier (OpenAI's 30-minute write is $2.50, so $0.50 on top of input) and $0 for the lower tier. A cold prefix on the higher tier is billed at input plus that premium.

## What each configuration does

- **A** pins the higher model. Floors are not consulted. `rule_id: pinned-higher`. Effort is set by code, not by the engine: `pinned()` in `core/decide.ts` sets thinking level **high** for the higher model and **medium** for the lower model, for A, B and routing-off alike. So A runs at high, not at Pi's default.
- **B** pins the lower model, including on a sensitive path, at thinking level medium (see A). This is the ablation, not the router, and it differs from A in effort as well as model. `rule_id: pinned-lower`
- **Best** starts on the lower model and uses the rules below.
- **Off.** `/route-off` (or `PIGATE_OFF=1`) pins the model the configuration names: the higher model for A and Best, the lower model for B. If that is not the current model, the next call switches to it, priced and logged like any switch, and it stays there for the session. `rule_id: routing-off`. Inside the plugin, a `decide` call with no pin (the error paths) keeps the current model.

## Which engine advises

`engine` in `policy.yaml` names the default, `rules`, which uses no LLM. The environment variable `PIGATE_ENGINE` replaces it for one run, for example `heuristic`, the second engine. Nothing else in the policy changes, and every trace record carries the engine id.

There is a third engine, `tuning-force-step-up`, for smoke runs on tuning tasks only. It asks for the higher model as soon as the history has a tool call, so the sub-task path can be tested on purpose. It does nothing unless `PIGATE_TUNING=1`, and `scripts/run-heldout.sh` refuses to start if that variable is set or if the engine is not `rules` or `heuristic`.

## Limits

- Cost ceiling: **$5** of reference spend per task. `cost_ceiling_usd`
- Latency target: **20 seconds** for the previous model call, measured by the plugin's own clock. `latency_target_ms`
- A switch estimate assumes **512** output tokens. The trace then stores the real usage. `expected_output_tokens`
- At most **2** sub-tasks per session. `max_subtasks`
- Providers where a step up after tool calls is refused (a sub-task is used instead): **google**. `tool_history_block_providers`
- **Run setting, not a policy rule:** `PIGATE_NEMOTRON_RPM` (the run scripts set 12). The plugin waits so Nemotron calls (B and Best, either route) start at least 5 seconds apart. 12 a minute is our choice, not a published limit. The wait changes no request and is left out of the call latency the policy sees. OpenAI calls are not paced.

## Floors

Applied after the engine answers. The task text is not read here, so a sentence cannot lower a floor or invent one.

| When | Minimum tier |
| --- | --- |
| A path is `auth/` or `payments/`, including `src/auth/...` | Higher |
| The user message starts with `TURN: review` or `TURN: plan` | Higher |

The words "review" or "auth" inside a normal sentence do not count.

If any of those four floor keys is missing, or is set below higher, Best uses the higher model anyway. `rule_id: floor-fail-closed`

If the floor matches and the engine was already on that model but asked for low effort, effort becomes high. `rule_id: floor-effort`

If the floor raises the tier, that wins over the budget and the ceiling. `rule_id: step-up-floor`

## Step up

Best moves from lower to higher only for one of these, in this order:

1. The floor raised the tier. `rule_id: step-up-floor`
2. The error handler has given up on the lower model: both Nemotron routes have failed (a 413, or a 429/503 after backoff and the keys are used up, on each). `rule_id: step-up-failure`
3. The previous call was slower than 20 seconds, the prefix size is known, and the task is still under the $5 ceiling. The $0.50 budget does not block this. `rule_id: step-up-latency`
4. The engine asked for higher, the prefix size is known, the task stays under $5, and either the switch costs at most **1.25×** staying or the engine's confidence is at least **0.75** and the switch costs at most **$0.50**. `rule_id: step-up-engine`

Otherwise Best stays. A switch that fails the budget and the ratio is `rule_id: no-switch-cost`. A switch that would pass $5, and is not a floor or a provider failure, is `rule_id: no-switch-ceiling`. An economic switch with no prefix size is also `rule_id: no-switch-cost`.

## Tool calls in the history

Best does not step up to a provider listed in `tool_history_block_providers` (policy.yaml; currently `google`) in the main session once the history has a tool call or a tool result. `rule_id: no-switch-tool-history`

This applies to every step-up rule above, floors and provider failures included, for a listed provider. The reason is Google's 400, "Function call is missing a thought_signature": Gemini rejects a tool call it did not sign, and the plugin does not edit Pi's request to add a signature. Before the first tool call there is nothing to reject, so a step up on the first call is allowed. After that, the way to the higher model is a sub-task: a fresh context that starts from a written hand-off.

**OpenAI is not listed.** The smoke on 12 Dec 2026 (`evidence/smoke-openai/`) sent Nemotron's tool call and its result to `gpt-6.2-sol` in Pi 1.9.1 and got a normal answer, so the main session may step up to OpenAI after tool calls. The first call after such a switch is billed as a cold prefix with the write premium (the smoke's call 2 reported 34256 cache-write tokens). Gemini is no longer in the pool; the entry stays as a guard.

Going back to the previous model after an error, and stepping down, are not blocked by this rule.

## Escalating with a sub-task

The plugin starts the sub-task itself. It adds no tool to Pi's request, so Pi's system prompt and tool list are untouched.

**When.** A turn's decision was `no-switch-tool-history` and the step-up it refused was `step-up-floor` or `step-up-engine`. At the end of that turn, before the next request, the plugin asks the policy once more whether a sub-task may run. A refused `step-up-latency` or `step-up-failure` does not start one, because a sub-task does not fix the main session's provider or its speed. A turn that ended in an error does not start one either.

**Who decides.** The engine is asked again, floors are applied after it, and the sub-task runs only if the engine or a floor says higher. `rule_id: subtask-escalate` when all of these hold: the main session is on the lower model, the engine or a floor asks for the higher model, the higher model is not marked failing, fewer than **2** sub-tasks have run in this session (`max_subtasks`), and the estimated cost stays under the $5 ceiling. Otherwise `rule_id: no-subtask`, and the reason says which check failed: routing is off or the config is not Best, the limit is reached, the main session is already on the higher model, the higher model is marked failing, the engine does not advise higher, or the ceiling would be passed.

**What it gets.** A written hand-off, built by code and not by a model: the user's task text (first 6000 characters), the files the main session edited or wrote, the last 3 tool results (the last 2500 characters of each), and the main session's last message (the last 1000 characters). The sub-task is a separate Pi process on the higher model in the same working directory, with no conversation history, so there are no unsigned tool calls to reject. It can read and edit files. The trace record stores the exact hand-off text.

**What comes back.** One new message, added after the turn's tool results: the sub-task's last text. Nothing earlier in Pi's request is changed. The main session keeps running on the lower model and sees that message on its next call.

**Cost.** The estimate is one cold call on the higher model with the hand-off as the prefix (four characters a token) and the usual 512 output tokens. A sub-task can run many calls, so this is a floor, not a forecast. The trace then stores the sub-task's real token counts, summed over its calls, in one record whose action is `subtask`. The switch loss it logs is the main session's history, which the sub-task does not see.

The sub-task's own plugin runs as config A and writes its trace to a temp folder, so each call is counted once.

A sub-task does the part it was handed. It does not move the main session to the higher model, so a floor is met only for that part. See `KNOWN_GAPS.md`.

## Step down

Best leaves the higher model only when all of these are true:

- Nothing has failed. A failed tool or test latches for the rest of the session. `rule_id: no-switch-failure`
- At least **3** turns have passed since the last step up. `rule_id: no-switch-cooldown`
- The engine's answer, after floors, is the lower model. If the engine still says higher, Best stays on the higher model even when a cold switch down would be cheaper. `rule_id: no-switch-same`
- The prefix size is known.
- A cold call on the lower model is strictly cheaper than staying, and it fits under the cost ceiling: reference spend so far plus the cold switch estimate must not pass `cost_ceiling_usd`. `rule_id: step-down`

If the cold call is not cheaper, Best stays. `rule_id: no-switch-cost`

A provider failure that cannot leave the floor stays. `rule_id: no-switch-floor-holds`

## Same model

If the engine and the floor already agree with the current model, Best stays. The trace still prices the other model, cold, so you can see what a switch would have cost. `rule_id: no-switch-same`

## When the code breaks

If the engine, the price table, or the policy file throws, Best stays on the current model and logs the error. `rule_id: stay-on-error`

## Two routes to the same Nemotron

Nemotron 3 Ultra can be reached two ways: OpenRouter (the `:free` id) and NVIDIA's own API (`nvidia/nemotron-3-ultra-550b-a55b`, Pi's built-in `nvidia` provider, key `NVIDIA_API_KEY`). They are one model: one reference price, the same floors, and moving between them is never counted as a switch.

**Where a run starts.** Configs B and Best ask OpenRouter's `GET /api/v1/key` how many free requests are left today. If it answers with fewer than **61** (`est_calls_per_run`, an estimate from smoke 2's 61 calls), the run starts on NVIDIA. If OpenRouter does not answer, the run starts on OpenRouter. NVIDIA publishes no per-key number, so it is never the one that is measured. Config A does not use Nemotron and skips this.

**Failover.** When the error handler below gives up on the current route, Best uses the other route for the next call and writes a trace record with `rule_id: provider-failover` and action `failover`. That record has no token usage and is not a model call. Each route can fail over once per session. When both have failed, the old behaviour applies: the failure is a `step-up-failure` candidate (and is refused after the first tool call, see above).

## Errors from the provider

These do not change the model inside the failed request. The next call does. The waits are Pi's own retries; the plugin only counts the attempts.

| Status | What happens |
| --- | --- |
| 413 | Do not retry that payload. Fail over to the other route. |
| 429 | Back off (250ms, then 500ms), then the next key of that provider, then fail over to the other route. |
| 503 | Two retries (200ms, then 400ms), then the next key, then fail over to the other route. |

Extra OpenRouter keys may not raise the free-tier cap.

## First call after a switch fails

If the first call after a switch returns a provider error, any status, the next call goes back to the model that was there before. `rule_id: switch-back-on-error`

The model that failed is marked failing for the rest of the session. Best does not pick it as a switch target again. A switch to it is refused. `rule_id: no-switch-target-failing`

The trace record for the call that goes back carries the provider's error text, and so does the record of the failed call. This rule runs before the engine, the floors, and the price checks, because the target is down. If the model it goes back to is the lower tier and a floor wanted the higher tier, the floor is not met for the rest of that session. That is a known gap. Going back is not a second step up, so it is not blocked by the failing mark. If the model it goes back to fails its own first call, nothing goes back again.

The plugin does not edit Pi's request to repair the error. The only change to Pi's session is that the failed message is dropped from the context so the next call can be sent.

## What a switch loses

The prompt cache, the previous model's thinking blocks, and that provider's session affinity. A switch is always priced as a cold cache. Compaction is also a cold cache, even if the plugin had marked the session warm.
