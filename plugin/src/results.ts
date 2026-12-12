import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { referenceForConfig, taskListPriceUsd, type PricedCall } from "./core/listPrice.ts";
import { PRICE_CHECKED_AT, priceGap } from "./prices.ts";
import { readTraces, TRACE_FIELDS, type TraceRecord } from "./pi/traces.ts";
import { assertNoKeyMaterial } from "./secrets.ts";
import { cacheHitRate, callsFor, costSplit, median, nemotronCallMs, openaiCallMs, ms, NOT_RECORDED, pct, secs, switchCount, traceOf, usd, wallClockSeconds, type Split } from "./metrics.ts";

export const CONFIGS = ["A", "B", "Best"] as const;
export type ConfigName = (typeof CONFIGS)[number];

export interface RunResult {
  task_id: string;
  config: ConfigName;
  passed: boolean;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  actual_usd: number;
  reference_usd: number;
  receipt: unknown;
}

const RUN_FIELDS = [
  "task_id",
  "config",
  "passed",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "actual_usd",
  "reference_usd",
] as const;

/** A run that did not happen. The reason is copied from runs/<config>/<id>/not-run.json, which a script writes from Harbor's own output. */
export interface NotRun {
  task_id: string;
  config: ConfigName;
  not_run: string;
}

export function heldoutIds(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function renderResults(dir: string): string {
  assertNoKeyMaterial(dir);
  const gap = priceGap();
  if (gap.input < 3 || gap.output < 3) {
    throw new Error(`price gap is under 3x (input ${gap.input}, output ${gap.output})`);
  }

  const heldoutPath = join(dir, "HELDOUT.md");
  const ids = heldoutIds(readFileSync(heldoutPath, "utf8"));
  if (ids.length === 0) throw new Error("HELDOUT.md has no task ids");
  const seen = new Set(ids);
  if (seen.size !== ids.length) throw new Error("HELDOUT.md repeats a task id");

  const runsDir = join(dir, "runs");
  const found = listRunIds(runsDir);
  for (const id of found) {
    if (!seen.has(id)) throw new Error(`runs/ has ${id}, which is not in HELDOUT.md`);
  }

  const rows: Array<RunResult | NotRun> = [];
  const listPrice = new Map<string, number>();
  const traces = new Map<string, TraceRecord[]>();
  for (const id of ids) {
    const idRows = CONFIGS.map((config) => readRun(runsDir, config, id));
    rows.push(...idRows);
    const bestRow = idRows.find((row) => row.config === "Best")!;
    const trace = "not_run" in bestRow ? [] : assertBestTrace(join(dir, "traces", `${id}.jsonl`), id);
    traces.set(id, trace);
    for (const row of idRows) {
      if ("not_run" in row) continue;
      listPrice.set(`${id}:${row.config}`, listPriceFor(row, trace));
    }
  }
  const cut = new Map<string, string>(); // runs whose last assistant message was a provider error
  for (const row of rows) {
    if ("not_run" in row) continue;
    const code = endedByError(runsDir, row.config, row.task_id);
    if (code) cut.set(`${row.task_id}:${row.config}`, code);
  }
  const done = (id: string, config: ConfigName) => rows.find((row) => row.task_id === id && row.config === config && !("not_run" in row)) as RunResult | undefined;

  const worse = ids.flatMap((id) => {
    const a = done(id, "A");
    const best = done(id, "Best");
    const aPrice = listPrice.get(`${id}:A`);
    const bestPrice = listPrice.get(`${id}:Best`);
    if (!a || !best || aPrice === undefined || bestPrice === undefined) return [];
    if (a.passed && !best.passed) return [`${id}: Best failed and A passed`];
    if (a.passed === best.passed && bestPrice > aPrice) {
      return [`${id}: Best list-price cost ${bestPrice} is higher than A ${aPrice}`];
    }
    return [];
  });

  const header = [
    "| task | config | attempts | passed | input_tokens | output_tokens | cache_read_tokens | cache_write_tokens | list_price_usd | actual_usd |",
    "| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  const lines = rows.map((row) =>
    "not_run" in row
      ? `| ${row.task_id} | ${row.config} | ${attempts(runsDir, row.config, row.task_id)} | ${row.not_run} | - | - | - | - | - | - |`
      : `| ${row.task_id} | ${row.config} | ${attempts(runsDir, row.config, row.task_id)} | ${row.passed}${cut.has(`${row.task_id}:${row.config}`) ? ` (cut short: provider error ${cut.get(`${row.task_id}:${row.config}`)})` : ""} | ${row.input_tokens} | ${row.output_tokens} | ${row.cache_read_tokens} | ${row.cache_write_tokens} | ${listPrice.get(`${row.task_id}:${row.config}`)} | ${row.actual_usd} |`,
  );
  const notRun = rows.filter((row) => "not_run" in row) as NotRun[];
  const missingA = ids.filter((id) => !done(id, "A"));
  const compare = ids.filter((id) => done(id, "A") && done(id, "Best")).length;
  const vsB = ids.flatMap((id) => {
    const b = done(id, "B");
    const best = done(id, "Best");
    if (!b || !best) return [];
    const short = ["B", "Best"].filter((c) => cut.has(`${id}:${c}`));
    const note = short.length > 0 ? ` (${short.join(" and ")} cut short by a provider error, so this is not a fair comparison)` : "";
    const bp = listPrice.get(`${id}:B`)!;
    const bestp = listPrice.get(`${id}:Best`)!;
    if (b.passed && !best.passed) return [`${id}: Best failed and B passed${note}`];
    if (b.passed === best.passed && bestp > bp) return [`${id}: same pass result, Best list-price cost ${bestp} is higher than B ${bp}${note}`];
    return [];
  });
  const bestRows = ids.flatMap((id) => {
    const best = done(id, "Best");
    if (!best) return [];
    const trace = traces.get(id)!;
    const receipt = best.receipt as { calls?: number; switches?: number; pinned_baseline_reference_usd?: number };
    const count = (action: string) => trace.filter((record) => record.action === action).length;
    return [`| ${id} | ${receipt.calls} | ${receipt.switches} | ${count("failover")} | ${count("subtask")} | ${receipt.pinned_baseline_reference_usd} |`];
  });
  const worseText = worse.length > 0 ? worse.map((line) => `- ${line}`).join("\n") : "Best did worse than A on none of the held-out ids.";
  return [
    "# RESULTS",
    "",
    "Generated by scripts/gen-results.ts from runs/ and traces/. Do not edit by hand.",
    "",
    "The main cost figure is list_price_usd. It is computed, not paid: the same sum the receipt uses, each call at that call's own model list price. A and B are pinned to one model, so the run's token totals are one call at that model. Best is summed from the trace. actual_usd beside it is actual spend: OpenAI calls are the provider-reported tokens at OpenAI's list price (the response has no dollars); the Nemotron routes write 0. attempts is the number of Harbor job folders under runs/<config>/<id>/harbor/. Only a run cut short by a provider rate limit is rerun, once; a finished run is never rerun. The row shows the latest attempt, and every attempt stays on disk.",
    "",
    "Waits: B and Best calls on the Nemotron routes were spaced at least 5000 ms apart (PIGATE_NEMOTRON_RPM=12; our choice, not a published limit). The wait was added after the first B and Best runs, so earlier attempts had none. It is not counted in the latency the policy sees. OpenAI calls were not paced. The per-call wait totals are in each run's pi.txt (`pace nemotron waited_ms=`), not summed here.",
    "",
    `Price gap checked before this file was written, prices dated ${PRICE_CHECKED_AT}: input ${gap.input}x, output ${gap.output}x. This script stops if either ratio is under 3.`,
    "",
    ...header,
    ...lines,
    "",
    ...metricsSection(dir, runsDir, ids, rows),
    "## Where Best did worse than A",
    "",
    "Worse means Best failed a task A passed, or both had the same pass bit and Best's list-price cost was higher.",
    "",
    worseText,
    "",
    missingA.length > 0
      ? `Best was compared with A on ${compare} of ${ids.length} ids. A was not run on ${missingA.length} id(s) (see the not-run rows above), so there is no A figure to compare Best with on those.`
      : `Best was compared with A on all ${ids.length} ids.`,
    "",
    "## Where Best did worse than B",
    "",
    vsB.length > 0 ? vsB.map((line) => `- ${line}`).join("\n") : "Best did worse than B on none of the ids where both ran.",
    "",
    cut.size > 0 ? `Runs cut short by a provider error (the agent's last assistant message was an error, so the pass bit says little about the model): ${[...cut.keys()].map((k) => `${k} [${cut.get(k)}]`).join(", ")}.` : "No run was cut short by a provider error.",
    "",
    "## Best receipts",
    "",
    "Counted from traces/ and the receipt. calls is the receipt's call count. switches counts only model switches; failover is a Nemotron route change, not a switch; subtask is a sub-task (a fresh child Pi). pinned_baseline_usd is the receipt's estimate: the same tokens repriced at the pinned higher-tier model's list price. It is not a run of A.",
    "",
    "| task | calls | switches | failovers | sub-tasks | pinned_baseline_usd (estimate) |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...bestRows,
    "",
    ...oldBest(dir),
    ...(notRun.length > 0 ? ["## Not run", "", ...notRun.map((row) => `- ${row.task_id} ${row.config}: ${row.not_run}`), ""] : []),
  ].join("\n");
}

function attempts(runsDir: string, config: ConfigName, id: string): number {
  const harbor = join(runsDir, config, id, "harbor");
  return existsSync(harbor) ? readdirSync(harbor).length : 0;
}

/** The earlier Best runs, moved to runs-old/ when the upper tier changed from Gemini to OpenAI. Shown as they were recorded. */
function oldBest(dir: string): string[] {
  const root = join(dir, "runs-old", "Best");
  if (!existsSync(root)) return [];
  const rows: string[] = [];
  for (const id of readdirSync(root)) {
    try {
      const r = JSON.parse(readFileSync(join(root, id, "result.json"), "utf8")) as RunResult;
      rows.push(`| ${id} | ${r.passed} | ${r.input_tokens} | ${r.output_tokens} | ${r.cache_read_tokens} | ${r.reference_usd} |`);
    } catch {
      // no result file in that old folder: nothing to show
    }
  }
  if (rows.length === 0) return [];
  return [
    "## Old Best runs: upper tier Gemini, not comparable to A",
    "",
    "These ran under policy v4 with Gemini 4 Hydrogen as the upper tier, before it was dropped (free quota 20 requests a day). They are in runs-old/Best/. A is now OpenAI gpt-6.2-sol, so these are not comparable to A. Their cost is the list price recorded at the time (Gemini prices for upper-tier calls).",
    "",
    "| task | passed | input_tokens | output_tokens | cache_read_tokens | list_price_usd (Gemini-tier prices) |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...rows,
    "",
  ];
}

function listRunIds(runsDir: string): string[] {
  const ids: string[] = [];
  for (const config of readdirSync(runsDir)) {
    if (!CONFIGS.includes(config as ConfigName)) throw new Error(`unexpected runs directory ${config}`);
    const configDir = join(runsDir, config);
    if (!statSync(configDir).isDirectory()) continue;
    for (const id of readdirSync(configDir)) ids.push(id);
  }
  return ids;
}

function readRun(runsDir: string, config: ConfigName, id: string): RunResult | NotRun {
  const path = join(runsDir, config, id, "result.json");
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    const marker = join(runsDir, config, id, "not-run.json");
    let reason = "not run: no run file";
    try {
      const m = JSON.parse(readFileSync(marker, "utf8")) as { status?: unknown };
      if (typeof m.status === "string") reason = m.status;
    } catch {
      // no marker: still shown as not run, never as a result
    }
    return { task_id: id, config, not_run: reason };
  }
  for (const field of RUN_FIELDS) {
    if (!(field in raw)) throw new Error(`${path} missing ${field}`);
  }
  if (raw.task_id !== id) throw new Error(`${path} task_id is ${String(raw.task_id)}`);
  if (raw.config !== config) throw new Error(`${path} config is ${String(raw.config)}`);
  if (typeof raw.passed !== "boolean") throw new Error(`${path} passed is not a boolean`);
  for (const field of ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "actual_usd", "reference_usd"] as const) {
    if (typeof raw[field] !== "number") throw new Error(`${path} ${field} is not a number`);
  }
  if (config === "Best" && (raw.receipt === null || typeof raw.receipt !== "object")) {
    throw new Error(`${path} Best run is missing a receipt`);
  }
  return raw as unknown as RunResult;
}

function listPriceFor(row: RunResult, trace: TraceRecord[]): number {
  const calls: PricedCall[] = [];
  for (const record of trace) {
    if (!record.usage) continue;
    calls.push({ model: record.model, usage: record.usage });
  }
  const priced = referenceForConfig(row.config, {
    input: row.input_tokens,
    output: row.output_tokens,
    cacheRead: row.cache_read_tokens,
    cacheWrite: row.cache_write_tokens,
  }, calls);
  if (row.config === "Best" && row.reference_usd !== priced) {
    throw new Error(`${row.task_id} reference_usd ${row.reference_usd} is not the per-call list price ${priced}`);
  }
  return priced;
}

function assertBestTrace(path: string, id: string): TraceRecord[] {
  let lines: TraceRecord[];
  try {
    lines = readTraces(path);
  } catch {
    throw new Error(`missing Best trace ${path}`);
  }
  if (lines.length === 0) throw new Error(`Best trace ${path} is empty`);
  for (const record of lines) {
    for (const field of TRACE_FIELDS) {
      if (!(field in record)) throw new Error(`${path} record missing ${field}`);
    }
    if (record.task_id !== id) throw new Error(`${path} task_id does not match`);
    if (record.outcome !== "passed" && record.outcome !== "failed") {
      throw new Error(`${path} outcome is not attached`);
    }
  }
  return lines;
}

/**
 * Smoke check. Reads one smoke run's trace, receipt, and Harbor output, and says whether the
 * cost total, the receipt, and Harbor's own token totals agree. Writes nothing and invents nothing.
 * It is not RESULTS.md and does not read HELDOUT.md or runs/.
 */
export function renderSmoke(dir: string, id: string): { markdown: string; agrees: boolean } {
  const trace = readTraces(join(dir, "smoke-traces", `${id}.jsonl`));
  if (trace.length === 0) throw new Error(`no smoke trace for ${id}`);
  const receipt = JSON.parse(readFileSync(join(dir, "smoke-traces", `${id}.receipt.json`), "utf8")) as {
    reference_usd: number;
    calls: number;
    switches: number;
  };
  const withUsage = trace.filter((record) => record.usage);
  const perCall = withUsage.reduce((sum, record) => sum + (record.reference_usd ?? 0), 0);
  const list = taskListPriceUsd(withUsage.map((record) => ({ model: record.model, usage: record.usage! })));
  const sum = (pick: (u: NonNullable<TraceRecord["usage"]>) => number) => withUsage.reduce((n, record) => n + pick(record.usage!), 0);
  const tokens = { input: sum((u) => u.input), output: sum((u) => u.output), cacheRead: sum((u) => u.cacheRead), cacheWrite: sum((u) => u.cacheWrite) };

  const jobs = join(dir, "smoke-runs", id, "harbor");
  const trial = readdirSync(jobs).flatMap((job) => readdirSync(join(jobs, job)).map((name) => join(jobs, job, name))).find((path) => statSync(path).isDirectory() && existsSync(join(path, "agent", "trajectory.json")));
  if (!trial) throw new Error(`no Harbor trajectory under ${jobs}`);
  const harbor = (JSON.parse(readFileSync(join(trial, "agent", "trajectory.json"), "utf8")) as { final_metrics: { total_prompt_tokens: number; total_completion_tokens: number; total_cached_tokens: number } }).final_metrics;
  const reward = readFileSync(join(trial, "verifier", "reward.txt"), "utf8").trim();

  const near = (a: number, b: number) => Math.abs(a - b) < 1e-12;
  const checks: [string, string, string, boolean][] = [
    ["list-price total: trace calls summed vs receipt", String(list.usd), String(receipt.reference_usd), near(list.usd, receipt.reference_usd)],
    ["list-price total: each record's reference_usd summed vs receipt", String(perCall), String(receipt.reference_usd), near(perCall, receipt.reference_usd)],
    ["calls with usage: trace vs receipt", String(withUsage.length), String(receipt.calls), withUsage.length === receipt.calls],
    ["switches: trace vs receipt", String(trace.filter((r) => r.action === "switch").length), String(receipt.switches), trace.filter((r) => r.action === "switch").length === receipt.switches],
    ["prompt tokens: trace input + cache read vs Harbor", String(tokens.input + tokens.cacheRead), String(harbor.total_prompt_tokens), tokens.input + tokens.cacheRead === harbor.total_prompt_tokens],
    ["completion tokens: trace vs Harbor", String(tokens.output), String(harbor.total_completion_tokens), tokens.output === harbor.total_completion_tokens],
    ["cache-read tokens: trace vs Harbor", String(tokens.cacheRead), String(harbor.total_cached_tokens), tokens.cacheRead === harbor.total_cached_tokens],
    ["missing list price", String(list.missing), String(receipt.missing_reference ?? 0), list.missing === (receipt.missing_reference ?? 0)],
  ];
  const rows = trace.map((r) => {
    const u = r.usage;
    return `| ${r.turn_index} | ${r.rule_id} | ${r.action} | ${r.model.id} | ${u ? u.input : "n/a"} | ${u ? u.output : "n/a"} | ${u ? u.cacheRead : "n/a"} | ${u ? u.cacheWrite : "n/a"} | ${r.reference_usd ?? "n/a"} | ${r.error ? r.error.replaceAll("|", "/").replace(/\s+/g, " ").slice(0, 80) : ""} |`;
  });
  const markdown = [
    `# Smoke check: ${id}`,
    "",
    "Generated from smoke-traces/ and smoke-runs/. Not RESULTS.md. Not a held-out run.",
    "",
    `Verifier reward: ${reward}`,
    "",
    "| turn | rule | action | model | input | output | cache read | cache write | reference_usd | error |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
    ...rows,
    "",
    "| check | left | right | agree |",
    "| --- | ---: | ---: | --- |",
    ...checks.map(([name, a, b, ok]) => `| ${name} | ${a} | ${b} | ${ok ? "yes" : "NO"} |`),
    "",
  ].join("\n");
  return { markdown, agrees: checks.every((c) => c[3]) };
}

/** The error code of a run's last assistant message, if that message was a provider error. Read from Pi's own output. */
function endedByError(runsDir: string, config: ConfigName, id: string): string | null {
  const harbor = join(runsDir, config, id, "harbor");
  if (!existsSync(harbor)) return null;
  const jobs = readdirSync(harbor).sort();
  const job = jobs[jobs.length - 1];
  if (!job) return null;
  for (const trial of readdirSync(join(harbor, job))) {
    const file = join(harbor, job, trial, "agent", "pi.txt");
    if (!existsSync(file)) continue;
    let last: { stopReason?: string; errorMessage?: string } | null = null;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.includes('"type":"message_end"')) continue;
      try {
        const m = (JSON.parse(line) as { message?: { role?: string; stopReason?: string; errorMessage?: string } }).message;
        if (m?.role === "assistant") last = m;
      } catch {
        // a partial line is not a message
      }
    }
    if (last?.stopReason === "error") return (last.errorMessage ?? "").match(/^\D{0,3}(\d{3})/)?.[1] ?? "unknown";
  }
  return null;
}

/**
 * Per-configuration and per-id figures, all computed from runs/ and traces/.
 * A figure with no record behind it prints "not recorded" (latency today, switches when a trace is missing).
 */
function metricsSection(dir: string, runsDir: string, ids: string[], rows: Array<RunResult | NotRun>): string[] {
  const done = rows.filter((row) => !("not_run" in row)) as RunResult[];
  const zero: Split = { cachedInput: 0, uncachedInput: 0, output: 0 };
  const perId: string[] = [];
  const perConfig: string[] = [];
  for (const config of CONFIGS) {
    const mine = ids.flatMap((id) => done.filter((r) => r.config === config && r.task_id === id));
    const total = { ...zero };
    let list = 0;
    let actual = 0;
    const allCalls: ReturnType<typeof callsFor> = [];
    const clocks: number[] = [];
    const latencies: number[] = []; // pooled OpenAI call durations
    const nemAll: number[] = []; // pooled Nemotron call durations, all runs
    const nemUnpaced: number[] = []; // same, runs with no pacing wait (exact)
    let switches: number | null = 0;
    for (const row of mine) {
      const trace = traceOf(dir, config, row.task_id);
      const calls = callsFor(config, { input: row.input_tokens, output: row.output_tokens, cacheRead: row.cache_read_tokens, cacheWrite: row.cache_write_tokens }, trace ?? []);
      const split = costSplit(calls);
      const rowList = split.cachedInput + split.uncachedInput + split.output;
      const clock = wallClockSeconds(runsDir, config, row.task_id);
      const sw = switchCount(trace);
      const durations = openaiCallMs(runsDir, config, row.task_id) ?? [];
      const lat = median(durations);
      const nem = nemotronCallMs(runsDir, config, row.task_id);
      nemAll.push(...(nem?.ms ?? []));
      if (nem && !nem.paced) nemUnpaced.push(...nem.ms);
      const nemCell = nem && nem.ms.length > 0 ? `${ms(median(nem.ms))}${nem.paced ? " (paced run)" : " (unpaced, exact)"}` : NOT_RECORDED;
      total.cachedInput += split.cachedInput;
      total.uncachedInput += split.uncachedInput;
      total.output += split.output;
      list += rowList;
      actual += row.actual_usd;
      allCalls.push(...calls);
      if (clock !== null) clocks.push(clock);
      latencies.push(...durations);
      switches = switches === null || sw === null ? null : switches + sw;
      perId.push(`| ${row.task_id} | ${config} | ${row.passed} | ${usd(rowList)} | ${usd(split.cachedInput)} | ${usd(split.uncachedInput)} | ${usd(split.output)} | ${usd(row.actual_usd)} | ${pct(cacheHitRate(calls))} | ${ms(lat)} | ${nemCell} | ${secs(clock)} | ${sw ?? NOT_RECORDED} |`);
    }
    const passed = mine.filter((r) => r.passed).length;
    const wallNote = clocks.length < mine.length ? ` (${clocks.length} of ${mine.length} recorded)` : "";
    perConfig.push(
      `| ${config} | ${passed} of ${ids.length} (${mine.length} finished) | ${passed > 0 ? usd(list / passed) : "n/a: no passes"} | ${usd(list)} | ${usd(total.cachedInput)} | ${usd(total.uncachedInput)} | ${usd(total.output)} | ${usd(actual)} | ${pct(cacheHitRate(allCalls))} | ${ms(median(latencies))} | ${ms(median(nemAll))} | ${ms(median(nemUnpaced))} | ${clocks.length > 0 ? secs(median(clocks)) + wallNote : NOT_RECORDED} | ${switches ?? NOT_RECORDED} |`,
    );
  }
  return [
    "## Summary per configuration",
    "",
    "Computed by script from runs/<config>/<id>/result.json, the plugin traces, and Harbor's trial result.json. Passed is out of the held-out ids. Cost per passed task is the configuration's list-price total over all its finished runs divided by its passes. List price is computed, not paid: the provider-reported tokens times the published list price, split as cached input (cache reads), uncached input (fresh input plus cache writes at input price and the write premium), and output. Actual spend is the recorded actual_usd (OpenAI calls at list price from provider-reported tokens; the Nemotron routes 0), so it is not an invoice. Cache hit rate is cache-read tokens over all prompt tokens. A run cut short by a provider error still counts as finished and failed (see the cut-short list below). Wall-clock is Harbor's trial start to finish for the latest attempt, including container setup and the verifier; for B and Best it includes the 5 s Nemotron pacing waits. Median latency per LLM call is Pi's own `durationMs` on each assistant message in the run's Pi session file (errored calls skipped), reported per provider because the two are not comparable. OpenAI calls were never paced, so that figure is exact. Nemotron calls (OpenRouter and NVIDIA) were paced at least 5 s apart on later runs, and the waits cannot be matched to single calls, so a Nemotron figure from a paced run may include a wait; the 'unpaced runs only' column uses only runs whose `pi.txt` has no pacing line, so it is exact but covers fewer calls (and is 'not recorded' where none exist). Switches are counted from each run's plugin trace. Dollar figures are rounded to 4 places.",
    "",
    "| config | tasks passed | cost per passed task (list, computed, not paid) | list total (computed, not paid) | list cached input | list uncached input | list output | actual spend | cache hit rate | median latency per OpenAI call (Pi durationMs) | median latency per Nemotron call, all runs (Pi durationMs, paced runs may include the wait) | median latency per Nemotron call, unpaced runs only (exact) | median wall-clock per task | switches |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...perConfig,
    "",
    "## Per task and configuration",
    "",
    "| task | config | passed | list total (computed, not paid) | list cached input | list uncached input | list output | actual spend | cache hit rate | median latency per OpenAI call (Pi durationMs) | median latency per Nemotron call (Pi durationMs; a paced run may include the wait) | wall-clock | switches |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...perId,
    "",
  ];
}
