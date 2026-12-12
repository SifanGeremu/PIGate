// Estimate, not a measurement. Prices the token counts of earlier runs at gpt-6.2-sol list price,
// to bound what 5 A runs and 5 Best runs could cost. Only runs with >= 300K cache-read tokens are used,
// because the short ones were cut off by provider errors and would make the estimate too low.
// ponytail: a different model uses different token counts (more reasoning output, different caching),
// so this is a rough guide. The runner's spend guard measures the real thing.
import { readFileSync, readdirSync } from "node:fs";
import { HIGHER, referenceUsd } from "../plugin/src/prices.ts";

const costs: number[] = [];
for (const config of ["B", "Best"]) {
  for (const id of readdirSync(`runs/${config}`)) {
    const r = JSON.parse(readFileSync(`runs/${config}/${id}/result.json`, "utf8"));
    if (r.cache_read_tokens < 300_000) continue;
    const usd = referenceUsd({ input: r.input_tokens, output: r.output_tokens, cacheRead: r.cache_read_tokens, cacheWrite: r.cache_write_tokens }, HIGHER);
    costs.push(usd);
    console.log(`${config} ${id}: ${usd.toFixed(3)} USD at ${HIGHER.id} list price`);
  }
}
const min = Math.min(...costs), max = Math.max(...costs), mean = costs.reduce((a, b) => a + b, 0) / costs.length;
console.log(`\nESTIMATE per run at ${HIGHER.id}: min ${min.toFixed(2)}, mean ${mean.toFixed(2)}, max ${max.toFixed(2)} USD (${costs.length} runs)`);
console.log(`ESTIMATE 5 A runs:    mean ${(5 * mean).toFixed(2)}, worst (5 x max) ${(5 * max).toFixed(2)} USD`);
console.log(`ESTIMATE 5 Best runs: at most the 5 A figure (a mix of OpenAI and free Nemotron calls)`);
console.log(`Stop rule: A alone above 8 USD -> stop. Spend guard in the runner: 10 USD.`);
