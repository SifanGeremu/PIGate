# Pi routing plugin

Routes each Pi model turn between Nemotron 3 Ultra (lower tier) and OpenAI `gpt-6.2-sol` (higher tier; Gemini 4 Hydrogen until policy v4, dropped for its 20-a-day free quota, see `MODEL_POOL.md`). Nemotron can be reached through OpenRouter (`:free`) or NVIDIA's own API; moving between those two is a logged `provider-failover`, not a model switch. Engines advise. Policy decides. Pi runs only in Docker.

## Versions

| Piece | Pin |
| --- | --- |
| Pi | `@earendil-works/pi-coding-agent` **1.9.1** (needs Node 22.19+) |
| Node image | `node:22.21-bookworm-slim` |
| Harbor | **0.28.0** (release checked 11 Dec 2026) |
| Harbor agent | built-in `pi` (`harbor.agents.installed.pi`). Not forked. |

Prices checked **12 Dec 2026**: `gpt-6.2-sol` $2.00 / $10.00, cache read $0.10, cache write premium $0.50 (OpenAI's pricing page). Nemotron 3 Ultra has no single list price. The estimator uses the lowest listed OpenRouter provider row, $0.158 / $2.20, cache read $0.08. The route we call is the `:free` id. Actual spend is $0 on Nemotron; for OpenAI it is the provider-reported tokens at list price.

## Install the plugin into the pinned Pi

```bash
docker compose -f docker/compose.yaml run --rm install
```

That builds an image with Pi 1.9.1 and copies this plugin to `/opt/pigate`. `pi --version` runs inside the container. Do not install Pi on the host.

Pi loads the extension from `~/.pi/agent/extensions/pigate` because `plugin/package.json` has a `pi.extensions` field.

## Run one configuration on a list of task ids

Commit `PREDICTIONS.md` first. Put the shared ids in `HELDOUT.md` unchanged, one id per line. Then:

```bash
bash scripts/run-heldout.sh Best
```

`A` and `B` are the same command. To run one id: `bash scripts/run-heldout.sh Best <task-id>`; the id must be listed in `HELDOUT.md`. The script stops if `PREDICTIONS.md` is not in git history, or if `HELDOUT.md` is missing. It does not edit `HELDOUT.md`.

Harbor is called once per id:

```bash
harbor run -d swe-rebench/swe-rebench-leaderboard -a pi --ak version=1.9.1 -m <model> -i swe-rebench/<task-id>
```

A uses `openai/gpt-6.2-sol`. B and Best start on `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, or on `nvidia/nemotron-3-ultra-550b-a55b` if OpenRouter's free requests for the day are fewer than the estimate (see `POLICY.md`). Best may call `setModel` to `gpt-6.2-sol`. The plugin is mounted at `/root/.pi/agent/extensions/pigate`. Best traces are mounted at `./traces`; A and B decision logs go to `runs/<config>/<id>/pigate-traces`. Keys come from the environment (`OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `NVIDIA_API_KEY`, in `.env`, not in the repo). `npm run check-keys` fails if any key shape is in `runs/` or `traces/`.

After the three configs:

```bash
npm test
node --experimental-strip-types scripts/gen-results.ts
node --experimental-strip-types scripts/brier.ts
```

`RESULTS.md` is written only by that script. Copy Harbor's result into `runs/<A|B|Best>/<task-id>/result.json` using `scripts/import-harbor-run.ts` so the table is not typed by hand.

## Commands inside Pi

- `/route` — last decisions, with stay and switch estimates
- `/route-off` — stop routing and pin the configured model (higher for A and Best, lower for B)
- The receipt (cost, model mix, cache hit rate, switches) is printed at the end of the task and written to `traces/<task-id>.receipt.json`

`PIGATE_MODE=A|B|Best` and `PIGATE_ENGINE=rules|heuristic`.

## Tests

```bash
npm test
```

Core tests do not start Pi.

## Code after the held-out runs

Tag `heldout-runs-code` marks the code that produced the held-out runs. Code changes after tag `heldout-runs-code` were made after the held-out runs. The traces and the run files come from the tagged code, not from the post-run fixes. `RESULTS.md` is regenerated from those run files and traces by the current generator, which gained its extra columns after the tag; its figures come from the same run files. The tag is on `fff7a9c`, the last commit before the first post-run code change (`e1a5ba7`); `ee33a00`, which was asked for, already contains post-run code (`/route-off` pinning, receipt fields, the results columns), so it is not the right commit. A few earlier B attempts under `runs/B/` were made with older code (see `git log`).

## Credits

Pi is used, not forked: [earendil-works/pi](https://github.com/earendil-works/pi), package `@earendil-works/pi-coding-agent`. Harbor's Pi agent is used, not forked. No router implementation was copied.

**My own parts** (everything under `plugin/`, `scripts/`, `tests/`, and the Markdown files in the repo root): the engines, the policy and its floors, the cost estimator, the route failover, the sub-task hand-off, the trace and receipt writers, the results generator, and the Brier script. **Not mine:** Pi 1.9.1, Harbor 0.28.0 and its `pi` agent, and the SWE-rebench dataset. Reference prices were checked on 12 Dec 2026: `gpt-6.2-sol` from OpenAI's pricing page (it matches Pi's bundled catalog), and Nemotron from the lowest listed row on OpenRouter's provider table. Gemini 4 Hydrogen prices (from LiteLLM and Bifrost, checked 11 Dec 2026) were used only for the earlier Best runs in `runs-old/`, which are not comparable to A. The failure scenarios in `PREDICTIONS.md` are the three from the interim submission.
