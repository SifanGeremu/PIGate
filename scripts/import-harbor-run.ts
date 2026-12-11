// Copies numbers out of a Harbor job directory into runs/<config>/<id>/result.json.
// Refuses to invent a token count. You still attach the Best trace outcome separately
// if the trace file is not already next to the run.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { referenceForConfig, type PricedCall } from "../plugin/src/core/listPrice.ts";
import { readTraces } from "../plugin/src/pi/traces.ts";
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

const calls = config === "Best" ? bestCalls(taskId) : [];
let reference: number;
try {
  reference = referenceForConfig(config as "A" | "B" | "Best", { input, output, cacheRead, cacheWrite }, calls);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
let receipt: unknown = null;
if (config === "Best") {
  const receiptPath = join("traces", `${taskId}.receipt.json`);
  try {
    receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { reference_usd?: unknown };
  } catch {
    console.error(`Best needs ${receiptPath} copied onto this JSON before gen-results. Left receipt null so the generator will refuse it.`);
  }
  if (receipt && typeof receipt === "object" && typeof (receipt as { reference_usd?: unknown }).reference_usd === "number") {
    const receiptUsd = (receipt as { reference_usd: number }).reference_usd;
    if (receiptUsd !== reference) {
      console.error(`refusing to write: receipt ${receiptUsd} is not the per-call list price ${reference}`);
      process.exit(1);
    }
  }
}
const body: Record<string, unknown> = {
  task_id: taskId,
  config,
  passed,
  input_tokens: input,
  output_tokens: output,
  cache_read_tokens: cacheRead,
  cache_write_tokens: cacheWrite,
  actual_usd: actualUsd(),
  reference_usd: reference,
  receipt,
};
const dest = join("runs", config, taskId);
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, "result.json"), `${JSON.stringify(body, null, 2)}\n`);
console.log(`wrote ${join(dest, "result.json")}`);

function bestCalls(taskId: string): PricedCall[] {
  const path = join("traces", `${taskId}.jsonl`);
  let records;
  try {
    records = readTraces(path);
  } catch (error) {
    console.error(`refusing to write a Best total without ${path}: ${(error as Error).message}`);
    process.exit(1);
  }
  if (records.length === 0) {
    console.error(`refusing to write a Best total without ${path}`);
    process.exit(1);
  }
  const calls: PricedCall[] = [];
  for (const record of records) {
    if (!record.usage) continue;
    calls.push({ model: record.model, usage: record.usage });
  }
  return calls;
}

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
