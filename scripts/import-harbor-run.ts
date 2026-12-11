// Copies numbers out of a Harbor job directory into runs/<config>/<id>/result.json.
// Refuses to invent a token count. You still attach the Best trace outcome separately
// if the trace file is not already next to the run.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { HIGHER_MODEL, LOWER_MODEL } from "../plugin/src/core/engines/models.ts";
import { taskListPriceUsd } from "../plugin/src/core/listPrice.ts";
import { actualUsd } from "../plugin/src/prices.ts";

const config = process.argv[2];
const taskId = process.argv[3];
const jobDir = process.argv[4];
if (!config || !taskId || !jobDir || !["A", "B", "Best"].includes(config)) {
  console.error("usage: scripts/import-harbor-run.ts <A|B|Best> <task-id> <harbor-job-dir>");
  process.exit(1);
}

const files = walk(resolve(jobDir));
const rewardFile = files.find((path) => path.endsWith("reward.json") || path.endsWith("result.json"));
const usageFile = files.find((path) => path.endsWith("trajectory.json")) ?? rewardFile;
if (!rewardFile && !usageFile) {
  console.error(`no result.json, reward.json, or trajectory.json under ${jobDir}`);
  process.exit(1);
}

let passed: boolean | null = null;
let input = 0;
let output = 0;
let cacheRead = 0;
let cacheWrite = 0;
let sawTokens = false;

for (const path of [rewardFile, usageFile]) {
  if (!path) continue;
  const json = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  if (typeof json.reward === "number") passed = json.reward > 0;
  if (typeof json.passed === "boolean") passed = json.passed;
  if (path !== usageFile) continue;
  const usage = (json.usage ?? json.metrics ?? json) as Record<string, unknown>;
  const inTok = num(usage.n_input_tokens, usage.input_tokens, usage.input);
  const outTok = num(usage.n_output_tokens, usage.output_tokens, usage.output);
  if (inTok !== null && outTok !== null) {
    input = inTok;
    output = outTok;
    cacheRead = num(usage.n_cache_tokens, usage.cache_read_tokens, usage.cacheRead) ?? 0;
    cacheWrite = num(usage.cache_write_tokens, usage.cacheWrite) ?? 0;
    sawTokens = true;
  }
}

if (passed === null || !sawTokens) {
  console.error("refusing to write: need a pass/fail and provider token counts in the job dir");
  process.exit(1);
}

const model = config === "A" ? HIGHER_MODEL : LOWER_MODEL;
const body: Record<string, unknown> = {
  task_id: taskId,
  config,
  passed,
  input_tokens: input,
  output_tokens: output,
  cache_read_tokens: cacheRead,
  cache_write_tokens: cacheWrite,
  actual_usd: actualUsd(),
  reference_usd: taskListPriceUsd([
    { model, usage: { input, output, cacheRead, cacheWrite } },
  ]).usd,
  receipt: null,
};
if (config === "Best") {
  console.error("Best needs the receipt file copied onto this JSON before gen-results. Left receipt null so the generator will refuse it.");
}
const dest = join("runs", config, taskId);
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, "result.json"), `${JSON.stringify(body, null, 2)}\n`);
console.log(`wrote ${join(dest, "result.json")}`);

function num(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}
