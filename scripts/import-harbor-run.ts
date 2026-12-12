// Copies numbers out of a Harbor job directory into runs/<config>/<id>/result.json.
// Refuses to invent a token count. You still attach the Best trace outcome separately
// if the trace file is not already next to the run.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { referenceForConfig, type PricedCall } from "../plugin/src/core/listPrice.ts";
import { attachOutcome, readTraces } from "../plugin/src/pi/traces.ts";
import { HIGHER, actualUsd } from "../plugin/src/prices.ts";
import { priceFor } from "../plugin/src/core/cost.ts";

const config = process.argv[2];
const taskId = process.argv[3];
const jobDir = process.argv[4];
if (!config || !taskId || !jobDir || !["A", "B", "Best"].includes(config)) {
  console.error("usage: scripts/import-harbor-run.ts <A|B|Best> <task-id> <harbor-job-dir>");
  process.exit(1);
}

const files = walk(resolve(jobDir));
// One trial: the folder that holds agent/trajectory.json. Its result.json has the tokens and the reward.
const trajectoryFile = files.find((path) => path.endsWith(join("agent", "trajectory.json")));
if (!trajectoryFile) {
  console.error(`no agent/trajectory.json under ${jobDir}`);
  process.exit(1);
}
const trial = resolve(trajectoryFile, "..", "..");
const result = JSON.parse(readFileSync(join(trial, "result.json"), "utf8")) as { agent_result?: Record<string, unknown>; verifier_result?: { rewards?: { reward?: number } } };
const trajectory = JSON.parse(readFileSync(trajectoryFile, "utf8")) as { final_metrics?: { extra?: { cache_write_tokens?: number } } };

let passed: boolean | null = null;
let input = 0;
let output = 0;
let cacheRead = 0;
let cacheWrite = 0;
let sawTokens = false;

const reward = result.verifier_result?.rewards?.reward;
if (typeof reward === "number") passed = reward > 0;
// Harbor's n_input_tokens counts cached tokens too. The trace and the price formula use Pi's way:
// input leaves out cache reads and writes, so take them out here.
const agent = result.agent_result ?? {};
const total = num(agent.n_input_tokens);
const outTok = num(agent.n_output_tokens);
if (total !== null && outTok !== null) {
  cacheRead = num(agent.n_cache_tokens) ?? 0;
  cacheWrite = num(trajectory.final_metrics?.extra?.cache_write_tokens) ?? 0;
  input = Math.max(0, total - cacheRead - cacheWrite);
  output = outTok;
  sawTokens = true;
}

if (passed === null || !sawTokens || input + output + cacheRead + cacheWrite === 0) {
  console.error("refusing to write: need a pass/fail and provider token counts above zero in the job dir (zero tokens means the provider never answered)");
  process.exit(1);
}

if (config === "Best") {
  // The verifier result is the outcome of every decision in the run. Pi does not know it, so it is attached here.
  try {
    attachOutcome(join("traces", `${taskId}.jsonl`), passed ? "passed" : "failed");
  } catch (error) {
    console.error(`refusing to write: cannot attach the outcome to traces/${taskId}.jsonl: ${(error as Error).message}`);
    process.exit(1);
  }
}
const calls = config === "Best" ? bestCalls(taskId) : [];
let reference: number;
try {
  reference = referenceForConfig(config as "A" | "B" | "Best", { input, output, cacheRead, cacheWrite }, calls);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
// Spend: A is all OpenAI. B is Nemotron ($0). Best is the sum of its calls, each at its own model's price.
const actual = config === "A" ? actualUsd({ input, output, cacheRead, cacheWrite }, HIGHER) : calls.reduce((sum, call) => sum + actualUsd(call.usage, priceFor(call.model)), 0);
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
  actual_usd: actual,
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
