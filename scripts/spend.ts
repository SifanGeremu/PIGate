// Prints total OpenAI spend so far, from provider-reported tokens in runs/*/*/result.json
// (each result's actual_usd) plus the smoke file. Exit 1 if it is over the limit (default 10 USD).
// ponytail: counts finished, imported runs only. A run in flight is not counted, so the guard can
// overshoot by at most one run. Upgrade path: read the live trace file of the running id.
import { existsSync, readFileSync, readdirSync } from "node:fs";

let total = 0;
for (const config of existsSync("runs") ? readdirSync("runs") : []) {
  for (const id of readdirSync(`runs/${config}`)) {
    const f = `runs/${config}/${id}/result.json`;
    if (existsSync(f)) total += Number(JSON.parse(readFileSync(f, "utf8")).actual_usd) || 0;
  }
}
const smoke = "evidence/smoke-openai/spend.json";
if (existsSync(smoke)) total += Number(JSON.parse(readFileSync(smoke, "utf8")).actual_usd) || 0;
const limit = Number(process.argv[2] ?? 10);
console.log(`openai spend so far (provider-reported tokens at list price): ${total.toFixed(4)} USD, limit ${limit}`);
process.exit(total > limit ? 1 : 0);
