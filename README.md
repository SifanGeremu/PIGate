# Pi routing plugin

Routes each Pi model turn between two providers. Engines advise. Policy decides. Pi runs only in Docker.

## Versions

| Piece | Pin |
| --- | --- |
| Pi | `@earendil-works/pi-coding-agent` **1.9.1** (needs Node 22.19+) |
| Node image | `node:22.21-bookworm-slim` |
| Harbor | **0.28.0** (release checked 11 Dec 2026) |
| Harbor agent | built-in `pi` (`harbor.agents.installed.pi`). Not forked. |

Prices checked by hand **12 Dec 2026**: Gemini 4 Hydrogen $1.50 / $7.50, cache read $0.075, cache write $0. Nemotron 3 Ultra has no single list price. The estimator uses the lowest listed OpenRouter provider row, $0.158 / $2.20, cache read $0.08. The route we call is the `:free` id. Actual spend is $0.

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

`A` and `B` are the same command. The script stops if `PREDICTIONS.md` is not in git history, or if `HELDOUT.md` is missing. It does not edit `HELDOUT.md`.

Harbor is called once per id:

```bash
harbor run -d swe-rebench/swe-rebench-leaderboard -a pi --ak version=1.9.1 -m <model> -i swe-rebench/<task-id>
```

A uses `google/gemini-4-hydrogen`. B and Best start on `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`. Best may call `setModel` to Gemini. The plugin is mounted at `/root/.pi/agent/extensions/pigate`. Traces are mounted at `./traces`. Keys come from the environment (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`), not from the repo.

After the three configs:

```bash
npm test
node --experimental-strip-types scripts/gen-results.ts
```

`RESULTS.md` is written only by that script. Copy Harbor's result into `runs/<A|B|Best>/<task-id>/result.json` using `scripts/import-harbor-run.ts` so the table is not typed by hand.

## Commands inside Pi

- `/route` — last decisions, with stay and switch estimates
- `/route-off` — stay on the current model
- The receipt is printed at the end of the task and written to `traces/<task-id>.receipt.json`

`PIGATE_MODE=A|B|Best` and `PIGATE_ENGINE=rules|heuristic`.

## Tests

```bash
npm test
```

Core tests do not start Pi.

## Credits

Pi is used, not forked: [earendil-works/pi](https://github.com/earendil-works/pi), package `@earendil-works/pi-coding-agent`. Harbor's Pi agent is used, not forked. No router implementation was copied. Reference prices were checked by hand on 11 Dec 2026. Gemini's sources are LiteLLM and Bifrost. Nemotron uses the lowest listed row on OpenRouter's provider table. The failure scenarios in `PREDICTIONS.md` are the three from the interim submission.
