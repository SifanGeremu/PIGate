import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "../plugin/src/core/decide.ts";
import { referenceForConfig, taskListPriceUsd } from "../plugin/src/core/listPrice.ts";
import { buildReceipt } from "../plugin/src/pi/receipt.ts";
import { traceFromDecision, writeTraces, type TraceRecord } from "../plugin/src/pi/traces.ts";
import { renderResults, renderSmoke } from "../plugin/src/results.ts";
import { session, stub, HIGHER_MODEL, LOWER_MODEL } from "./session.ts";

function result(id: string, config: string, passed: boolean, reference: number, receipt: unknown) {
  return {
    task_id: id,
    config,
    passed,
    input_tokens: 100,
    output_tokens: 20,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    actual_usd: 0,
    reference_usd: reference,
    receipt,
  };
}

function fixture(dir: string, ids: string[], extra?: (dir: string) => void) {
  writeFileSync(join(dir, "HELDOUT.md"), `${ids.join("\n")}\n`);
  for (const id of ids) {
    const records = recordsFor(id);
    const calls = records.filter((record) => record.usage).map((record) => ({ model: record.model, usage: record.usage! }));
    const bestUsd = referenceForConfig("Best", { input: 0, output: 0 }, calls);
    for (const config of ["A", "B", "Best"] as const) {
      const folder = join(dir, "runs", config, id);
      mkdirSync(folder, { recursive: true });
      const passed = !(config === "Best" && id === "worse");
      const reference = config === "Best"
        ? bestUsd
        : referenceForConfig(config, { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 });
      const receipt = config === "Best" ? { label: "estimate", actual_usd: 0, reference_usd: reference } : null;
      writeFileSync(join(folder, "result.json"), JSON.stringify(result(id, config, passed, reference, receipt)));
    }
    mkdirSync(join(dir, "traces"), { recursive: true });
    writeTraces(join(dir, "traces", `${id}.jsonl`), records);
  }
  extra?.(dir);
}

function blank(id: string, turn: number): TraceRecord {
  return traceFromDecision(decide(session(), { engine: stub(HIGHER_MODEL) }), {
    decisionId: `${id}-${turn}`,
    ts: "2026-12-11T00:00:00.000Z",
    taskId: id,
    turnIndex: turn,
  });
}

function recordsFor(id: string): TraceRecord[] {
  if (id !== "costlier") {
    const record = blank(id, 1);
    record.outcome = id === "worse" ? "failed" : "passed";
    record.usage = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 };
    record.reference_usd = 0.1;
    return [record];
  }
  const first = blank(id, 1);
  first.model = LOWER_MODEL;
  first.action = "stay";
  first.outcome = "passed";
  first.usage = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 };
  first.reference_usd = 0;
  const second = blank(id, 2);
  second.model = HIGHER_MODEL;
  second.action = "switch";
  second.outcome = "passed";
  second.usage = { input: 1_000, output: 100, cacheRead: 0, cacheWrite: 0 };
  second.reference_usd = 0;
  return [first, second];
}

test("the table copies run files and names where Best did worse", () => {
  const dir = mkdtempSync(join(tmpdir(), "pigate-results-"));
  fixture(dir, ["ok", "worse", "costlier"]);
  const md = renderResults(dir);
  const aPrice = taskListPriceUsd([
    { model: HIGHER_MODEL, usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 } },
  ]).usd;
  const bestSwitch = taskListPriceUsd([
    { model: LOWER_MODEL, usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 } },
    { model: HIGHER_MODEL, usage: { input: 1_000, output: 100, cacheRead: 0, cacheWrite: 0 } },
  ]).usd;
  const lowerOnly = taskListPriceUsd([
    { model: LOWER_MODEL, usage: { input: 1_100, output: 120, cacheRead: 0, cacheWrite: 0 } },
  ]).usd;
  assert.notEqual(bestSwitch, lowerOnly);
  assert.ok(bestSwitch > aPrice);
  assert.match(md, /\| ok \| A \| 0 \| true \| 100 \|/);
  assert.match(md, /\| worse \| Best \| 0 \| false \|/);
  assert.match(md, /worse: Best failed and A passed/);
  assert.match(md, /computed, not paid/);
  assert.match(md, /\| list_price_usd \| actual_usd \|/);
  assert.ok(md.includes(`| ok | A | 0 | true | 100 | 20 | 0 | 0 | ${aPrice} | 0 |`));
  assert.match(md, /Price gap checked .* input 12\.658227848101266x, output 4\.545454545454545x/);
  assert.ok(md.includes(`costlier: Best list-price cost ${bestSwitch} is higher than A ${aPrice}`));
  assert.doesNotMatch(md, /list-price cost 0\.2/);
  assert.doesNotMatch(md, /ok: Best/);
  assert.equal(buildReceipt(recordsFor("costlier")).reference_usd, bestSwitch);
  assert.throws(() => referenceForConfig("Best", { input: 1100, output: 120 }, []), /no per-call usage/);
});

test("a missing held-out id, an extra id, or a missing trace is refused", () => {
  const missing = mkdtempSync(join(tmpdir(), "pigate-results-"));
  fixture(missing, ["ok"]);
  writeFileSync(join(missing, "HELDOUT.md"), "ok\nabsent\n");
  mkdirSync(join(missing, "runs", "A", "absent"), { recursive: true });
  writeFileSync(join(missing, "runs", "A", "absent", "not-run.json"), JSON.stringify({ status: "not run: rate limit" }));
  const md = renderResults(missing); // a missing run is shown as not run, with the reason from its marker, never as a result
  assert.match(md, /\| absent \| A \| 0 \| not run: rate limit \| - \|/);
  assert.match(md, /\| absent \| B \| 0 \| not run: no run file \| - \|/);
  assert.match(md, /\| absent \| Best \| 0 \| not run: no run file \| - \|/);
  assert.match(md, /A was not run on 1 id/);

  const extra = mkdtempSync(join(tmpdir(), "pigate-results-"));
  fixture(extra, ["ok"]);
  const stray = join(extra, "runs", "A", "not-held-out");
  mkdirSync(stray, { recursive: true });
  writeFileSync(join(stray, "result.json"), "{}");
  assert.throws(() => renderResults(extra), /not in HELDOUT.md/);

  const noTrace = mkdtempSync(join(tmpdir(), "pigate-results-"));
  fixture(noTrace, ["ok"]);
  writeFileSync(join(noTrace, "traces", "ok.jsonl"), "");
  assert.throws(() => renderResults(noTrace), /empty|outcome/);
});

test("the smoke check agrees on a consistent run and flags a receipt that does not match", () => {
  const dir = mkdtempSync(join(tmpdir(), "pigate-smoke-"));
  const id = "smoke-1";
  const usage = { input: 1000, output: 100, cacheRead: 500, cacheWrite: 0 };
  const records = [0, 1].map((turn) => {
    const record = blank(id, turn);
    record.usage = usage;
    record.reference_usd = taskListPriceUsd([{ model: record.model, usage }]).usd;
    return record;
  });
  mkdirSync(join(dir, "smoke-traces"), { recursive: true });
  writeTraces(join(dir, "smoke-traces", `${id}.jsonl`), records);
  const receipt = buildReceipt(records);
  const writeReceipt = (value: unknown) => writeFileSync(join(dir, "smoke-traces", `${id}.receipt.json`), JSON.stringify(value));
  const trial = join(dir, "smoke-runs", id, "harbor", "job", "trial");
  mkdirSync(join(trial, "agent"), { recursive: true });
  mkdirSync(join(trial, "verifier"), { recursive: true });
  writeFileSync(join(trial, "verifier", "reward.txt"), "1");
  writeFileSync(
    join(trial, "agent", "trajectory.json"),
    JSON.stringify({ final_metrics: { total_prompt_tokens: 3000, total_completion_tokens: 200, total_cached_tokens: 1000 } }),
  );

  writeReceipt(receipt);
  const ok = renderSmoke(dir, id);
  assert.equal(ok.agrees, true);
  assert.match(ok.markdown, /Verifier reward: 1/);

  writeReceipt({ ...receipt, reference_usd: receipt.reference_usd + 0.01 });
  assert.equal(renderSmoke(dir, id).agrees, false);
});

test("the summary and per-task tables give the requested figures, and say 'not recorded' when nothing is", () => {
  const dir = mkdtempSync(join(tmpdir(), "pigate-metrics-"));
  fixture(dir, ["ok", "costlier"], (d) => {
    for (const id of ["ok", "costlier"]) {
      const file = join(d, "runs", "Best", id, "result.json");
      const r = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...r, passed: false }));
    }
    const trial = join(d, "runs", "A", "ok", "harbor", "job1", "trial1");
    mkdirSync(trial, { recursive: true });
    writeFileSync(join(trial, "result.json"), JSON.stringify({ started_at: "2026-12-12T10:00:00Z", finished_at: "2026-12-12T10:02:05Z" }));
  });
  const md = renderResults(dir);
  const aOne = taskListPriceUsd([{ model: HIGHER_MODEL, usage: { input: 100, output: 20 } }]).usd;
  assert.match(md, /\| A \| 2 of 2 \(2 finished\) \| \$/);
  assert.match(md, /\| Best \| 0 of 2 \(2 finished\) \| n\/a: no passes \|/);
  assert.match(md, /computed, not paid/);
  // A on "ok": 125 s from the Harbor trial; no latency anywhere; A has no pigate-traces so switches are not recorded
  const aOk = md.split("\n").find((l) => l.startsWith("| ok | A | true |"))!;
  assert.ok(aOk.includes(`$${aOne.toFixed(4)}`));
  assert.ok(aOk.endsWith("| not recorded | not recorded | 125 s | not recorded |"), aOk);
  // Best on "costlier": one switch in its trace
  const bestCostlier = md.split("\n").find((l) => l.startsWith("| costlier | Best | false | $"))!;
  assert.ok(bestCostlier.endsWith("| not recorded | not recorded | not recorded | 1 |"), bestCostlier);
});

test("the receipt has the model mix and the cache hit rate", () => {
  const records = recordsFor("costlier");
  records[1].usage = { input: 100, output: 10, cacheRead: 900, cacheWrite: 0 };
  const receipt = buildReceipt(records);
  assert.deepEqual(receipt.model_mix, { [LOWER_MODEL.id]: 1, [HIGHER_MODEL.id]: 1 });
  assert.equal(receipt.cache_hit_rate, 900 / (100 + 100 + 900));
  assert.equal(buildReceipt([]).cache_hit_rate, null);
});
