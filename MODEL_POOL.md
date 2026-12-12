# Model pool

Checked 2026-12-12. Policy v5. The 3x rule: the higher tier must cost at least 3x the lower tier on input and on output. `plugin/src/prices.ts` stops the results script if it does not.

| tier | model | route | input $/1M | cached input $/1M | output $/1M | source |
| --- | --- | --- | ---: | ---: | ---: | --- |
| higher | OpenAI `gpt-6.2-sol` | OpenAI API, Pi provider `openai` | 2.00 | 0.10 | 10.00 | https://developers.openai.com/api/docs/pricing (standard) |
| lower | Nemotron 3 Ultra | OpenRouter `:free` or NVIDIA API (one logical model) | 0.158 | 0.08 | 2.20 | https://openrouter.ai/nvidia/nemotron-3-ultra-550b-a55b |

Both ratios, computed in `plugin/src/prices.ts` (`priceGap()`):

- input: 2.00 / 0.158 = 12.66x (needs 3x)
- output: 10.00 / 2.20 = 4.55x (needs 3x)

The 30-minute cache write on gpt-6.2-sol is $2.50, so the premium on top of input is $0.50. It is in the cost estimator.

## Why gpt-6.2-sol and not gpt-5.4

gpt-5.4 was the first choice. It exists on this key and Pi 1.9.1 has it. OpenAI's pricing page does not list it, so its price could not be confirmed on OpenAI's own page. Its model page gave numbers that could not be read as input, cached and output. Pi's catalog says $2.50 / $0.25 / $15.00, but the rule was OpenAI's own page. So the fallback was used: the cheapest OpenAI model that is confirmed on that page and passes 3x.

## Checked and not used

| model | input | output | output ratio | result |
| --- | ---: | ---: | ---: | --- |
| gpt-6.1-terra | 1.00 | 5.00 | 2.27x | fails the 3x output rule |
| gpt-6-luna | 0.10 | 0.50 | 0.23x | fails (cheaper than the lower tier) |
| gpt-6.3-astra | 8.00 | 40.00 | 18.2x | passes, more expensive than needed |
| Gemini 4 Hydrogen | 1.50 | 7.50 | 3.41x | dropped: free quota is 20 requests a day, so A could not run. Old Best runs used it as the upper tier: `runs-old/`. |

## Configs

- A: gpt-6.2-sol pinned. It ran at thinking level **high** (`pinned()` in `plugin/src/core/decide.ts` sets high for the higher model; each A run's `pi.txt` logs `thinking_level_changed` to `high`). It was not run at Pi's default effort.
- B: Nemotron 3 Ultra pinned, at thinking level **medium** (set by the same `pinned()`), so A and B differ in effort as well as in model.
- Best: the router. "Best" is the name of the config, not a claim that it is the best model.

Pi 1.9.1 support: the bundled catalog lists provider `openai`, model `gpt-6.2-sol` with the same prices. Tool-call history after a Nemotron to OpenAI switch: tested on 12 Dec 2026 in Pi 1.9.1 in Docker (`evidence/smoke-openai/`, 2 calls: call 1 Nemotron via NVIDIA with one bash tool call, call 2 `gpt-6.2-sol`). Call 2 answered normally. The call after the switch reported 34256 cache-write tokens, 3 uncached input tokens and 5 output tokens, about $0.086 at list price (computed from those tokens).

## Cost estimate before the runs (labelled estimate)

From `scripts/estimate-cost.ts`: earlier Nemotron runs with at least 300K cache-read tokens (5 runs), repriced at `gpt-6.2-sol` list prices: min $0.34, mean $0.85, max $1.20 per run. Five A runs: about $4.25 (mean) and at most about $6.02 (5 x max). Five Best runs: at most the A figure, because some calls stay on free Nemotron. A alone is under the $8 stop line. The run scripts stop everything if OpenAI spend from provider-reported tokens passes $10 (`scripts/spend.ts`). A different model writes different reasoning output and caches differently, so this is a guide, not a bound.
