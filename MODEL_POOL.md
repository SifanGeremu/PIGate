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

- A: gpt-6.2-sol pinned, default effort.
- B: Nemotron 3 Ultra pinned.
- Best: the router. "Best" is the name of the config, not a claim that it is the best model.

Pi 1.9.1 support: the bundled catalog lists provider `openai`, model `gpt-6.2-sol` with the same prices. Whether tool-call history works after a Nemotron to OpenAI switch is tested in the smoke below.
