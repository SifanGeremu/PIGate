# Memo

To: VP of Engineering, Copperline
From: Sifan Geremu
Date: 11 December 2026

**Recommendation: do not turn Best on for real work yet. Keep the pair, and use the pin until held-out runs exist.**

Use Gemini 4 Hydrogen on Google AI Studio as the higher model and Nemotron 3 Ultra on OpenRouter's free route as the lower model. They are different providers. On 11 December 2026 Gemini was checked by hand at $1.50 / $7.50 per million tokens. Nemotron has no single list price. The router uses the lowest listed OpenRouter row, $0.158 / $2.20, which is 9.493670886075948 times on input and 3.4090909090909087 times on output. The free route's invoice is $0. I do not have a held-out table, so I cannot say Best saves money or passes more tasks. Turning it on today would be a guess.

What the router is built to do, once those runs exist: start on the cheaper model, stay when a cold switch is the expensive move, and step up for an auth or payments path, a provider failure, a call slower than 20 seconds, or a confident engine answer inside a $0.50 reference budget and a $5 task ceiling. At a 33k-token prefix, staying warm on Gemini is $0.006315 of reference cost and switching cold to Nemotron is $0.0063404, so a warm session does not step down for price. One failed test does not step down either. Compaction is priced as a cold cache. Those figures are the formula in `DESIGN.md`, checked by unit tests. They are not provider bills.

An engineer sees `/route` for the last decisions (model, rule, stay cost, switch cost) and a receipt at the end of the task. The receipt shows actual spend $0, reference spend, and a labelled estimate of the same tokens at Gemini's list price. One command turns routing off: `/route-off`. The model that is already selected stays. Config A and config B pin a model and ignore the router, which is how you compare.

I would revisit the recommendation when `RESULTS.md` exists and says, from the run files, whether Best passed fewer tasks than A or spent more reference cost. Until that sentence is generated rather than written, leave Best off.
