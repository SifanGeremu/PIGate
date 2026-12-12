# Memo to Copperline's VP of Engineering

**Recommendation: do not roll the router out on this evidence. Keep the pinned Gemini 4 Hydrogen setup (config A) as the default and keep routing off (`/route-off`) until A has been measured on the same tasks.** This memo cannot say routing saved money, because the comparison it needs does not exist.

**The held-out set is incomplete, and why.** `RESULTS.md` covers the five ids in `HELDOUT.md`. Config A was not run on any of them: Google's free tier for `gemini-4-hydrogen` on our key allows 20 requests a day, the quota was already used on 12 Dec 2026, and Google's 429 said so (`runs/A/*/not-run.json`). B and Best did run on all five ids, but most of those runs were cut short: the Nemotron routes (NVIDIA and OpenRouter, both free tiers) answered 429 and the agent stopped. `RESULTS.md` marks each such run "cut short" and lists them. The pass bit of a cut-short run says little about the model.

**What routing saved and cost.** Nothing can be claimed. Best made no model switch on any id (`RESULTS.md`, Best receipts table). Its two Gemini sub-task attempts per run, where they were tried, failed on Google's quota. So Best behaved like B plus failed escalations. Actual spend was $0 on the free routes; the figures in `RESULTS.md` are list-price estimates, computed, not paid. The receipt's "pinned baseline" is Best's tokens repriced at Gemini's list price. It is an estimate, not a run of A, and not money saved.

**What worked, with evidence.** The plugin loads in Pi 1.9.1 under Harbor, writes one decision record per call (`traces/`), logs reported tokens after every call, moves between the two Nemotron routes and records that as a failover rather than a switch, and starts a Gemini sub-task by itself when a step up is refused (seen once with a forced engine in a tuning smoke: `evidence/smoke/`). The estimates match reported usage in total but sometimes assume a warm cache when the provider reported none (`DRIFT.md`). Floors, the two engines and the cost estimator are covered by unit tests, not by held-out runs.

**What an engineer will see.** `/route` explains the last decisions. At the end of a task, a receipt labelled "estimate". Every decision is one JSONL line in `traces/`. Failures: see `FAILURES.md`; every known gap is in `KNOWN_GAPS.md`.

**How to turn it off.** Type `/route-off` in Pi. To run without the plugin's routing for a whole run, set `PIGATE_MODE=A` (pinned to Gemini) or `PIGATE_MODE=B` (pinned to Nemotron).

**What would change this recommendation.** A paid-tier Gemini key, so A can run on the same five ids, and a Nemotron route with enough quota to finish a run. Then rerun A, B and Best and compare. Until then this is a working pipeline with an untested payoff.
