import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "../plugin/src/core/decide.ts";
import { traceFromDecision, writeTraces } from "../plugin/src/pi/traces.ts";
import { renderResults } from "../plugin/src/results.ts";
import { session, stub, HIGHER_MODEL } from "./session.ts";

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
    for (const config of ["A", "B", "Best"] as const) {
      const folder = join(dir, "runs", config, id);
      mkdirSync(folder, { recursive: true });
      const passed = !(config === "Best" && id === "worse");
      const reference = config === "Best" && id === "costlier" ? 0.2 : 0.1;
      const receipt = config === "Best" ? { label: "estimate", actual_usd: 0, reference_usd: reference } : null;
      writeFileSync(join(folder, "result.json"), JSON.stringify(result(id, config, passed, reference, receipt)));
    }
    const record = traceFromDecision(decide(session(), { engine: stub(HIGHER_MODEL) }), {
      decisionId: `${id}-1`,
      ts: "2026-12-11T00:00:00.000Z",
      taskId: id,
      turnIndex: 1,
    });
    record.outcome = id === "worse" ? "failed" : "passed";
    record.usage = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 };
    record.reference_usd = 0.1;
    mkdirSync(join(dir, "traces"), { recursive: true });
    writeTraces(join(dir, "traces", `${id}.jsonl`), [record]);
  }
  extra?.(dir);
}

test("the table copies run files and names where Best did worse", () => {
  const dir = mkdtempSync(join(tmpdir(), "pigate-results-"));
  fixture(dir, ["ok", "worse", "costlier"]);
  const md = renderResults(dir);
  assert.match(md, /\| ok \| A \| true \| 100 \|/);
  assert.match(md, /\| worse \| Best \| false \|/);
  assert.match(md, /worse: Best failed and A passed/);
  assert.match(md, /computed, not paid/);
  assert.match(md, /\| list_price_usd \| actual_usd \|/);
  assert.match(md, /\| ok \| A \| true \| 100 \| 20 \| 0 \| 0 \| 0.1 \| 0 \|/);
  assert.match(md, /Price gap checked .* input 6x, output 3.75x/);
  assert.match(md, /costlier: Best list-price cost 0.2 is higher than A 0.1/);
  assert.doesNotMatch(md, /ok: Best/);
});

test("a missing held-out id, an extra id, or a missing trace is refused", () => {
  const missing = mkdtempSync(join(tmpdir(), "pigate-results-"));
  fixture(missing, ["ok"]);
  writeFileSync(join(missing, "HELDOUT.md"), "ok\nabsent\n");
  assert.throws(() => renderResults(missing), /missing run file/);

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
