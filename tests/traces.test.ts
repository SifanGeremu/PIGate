import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "../plugin/src/core/decide.ts";
import { applySubtaskSpec, findSubtaskSpec } from "../plugin/src/pi/subtask.ts";
import { pathsIn, turnClassIn, userTextFromEntries } from "../plugin/src/pi/snapshot.ts";
import { TRACE_FIELDS, attachOutcome, traceFromDecision, usageFromUnknown, writeTraces } from "../plugin/src/pi/traces.ts";
import { buildReceipt } from "../plugin/src/pi/receipt.ts";
import { taskListPriceUsd } from "../plugin/src/core/listPrice.ts";
import { referenceUsd, HIGHER } from "../plugin/src/prices.ts";
import { session, stub, HIGHER_MODEL } from "./session.ts";

test("a decision trace has every required field and actual spend 0", () => {
  const decision = decide(session(), { engine: stub(HIGHER_MODEL, 0.9) });
  const record = traceFromDecision(decision, {
    decisionId: "t-1",
    ts: "2026-12-11T00:00:00.000Z",
    taskId: "demo",
    turnIndex: 1,
  });
  for (const field of TRACE_FIELDS) assert.ok(field in record, field);
  assert.equal(record.actual_usd, 0);
  assert.equal(record.rule_id, "step-up-engine");
  assert.equal(record.usage, null);
  assert.ok(record.stay_estimate.usd !== null);
  assert.ok(record.switch_estimate.usd !== null);
});

test("usage accepts Pi's camelCase and snake_case reports", () => {
  assert.deepEqual(usageFromUnknown({ input: 10, output: 2, cacheRead: 8, cacheWrite: 1 }), {
    input: 10,
    output: 2,
    cacheRead: 8,
    cacheWrite: 1,
  });
  assert.deepEqual(usageFromUnknown({ prompt_tokens: 10, completion_tokens: 2, cache_read: 4 }), {
    input: 10,
    output: 2,
    cacheRead: 4,
    cacheWrite: 0,
  });
  assert.equal(usageFromUnknown({}), null);
});

test("outcome attach rewrites the same lines instead of adding decisions", () => {
  const dir = mkdtempSync(join(tmpdir(), "pigate-"));
  const path = join(dir, "task.jsonl");
  const record = traceFromDecision(decide(session(), { engine: stub(HIGHER_MODEL) }), {
    decisionId: "t-1",
    ts: "2026-12-11T00:00:00.000Z",
    taskId: "demo",
    turnIndex: 1,
  });
  writeTraces(path, [record]);
  const updated = attachOutcome(path, "passed");
  assert.equal(updated.length, 1);
  assert.equal(updated[0].outcome, "passed");
  assert.equal(readFileSync(path, "utf8").trim().split("\n").length, 1);
});

test("the receipt reprices reported tokens at the higher list price and labels the estimate", () => {
  const record = traceFromDecision(decide(session(), { engine: stub(HIGHER_MODEL) }), {
    decisionId: "t-1",
    ts: "2026-12-11T00:00:00.000Z",
    taskId: "demo",
    turnIndex: 1,
  });
  record.usage = { input: 1000, output: 100, cacheRead: 800, cacheWrite: 0 };
  record.reference_usd = 0.001;
  record.actual_usd = 0;
  const receipt = buildReceipt([record]);
  const ownModel = taskListPriceUsd([{ model: record.model, usage: record.usage }]).usd;
  assert.equal(receipt.label, "estimate");
  assert.equal(receipt.actual_usd, 0);
  assert.equal(receipt.reference_usd, ownModel);
  assert.notEqual(receipt.reference_usd, 0.001);
  assert.equal(
    receipt.pinned_baseline_reference_usd,
    referenceUsd({ input: 1000, output: 100, cacheRead: 800, cacheWrite: 0 }, HIGHER),
  );
});

test("sub-task specs are the only payload edit, and ordinary text is not one", () => {
  assert.equal(findSubtaskSpec("please fix the parser"), null);
  assert.equal(findSubtaskSpec("SUBTASK: cover the empty input"), "cover the empty input");
  const payload = { messages: [{ role: "user", content: "do it" }] };
  const skipped = applySubtaskSpec(payload, null);
  assert.equal(skipped.changed, false);
  assert.equal(skipped.payload, payload);
  const applied = applySubtaskSpec(payload, "cover the empty input");
  assert.equal(applied.changed, true);
  const text = (applied.payload as { messages: { content: string }[] }).messages[0].content;
  assert.match(text, /Sub-task spec: cover the empty input/);
  assert.equal((payload.messages[0] as { content: string }).content, "do it");
  const odd = applySubtaskSpec({ messages: [{ role: "user", content: { blob: 1 } }] }, "x");
  assert.equal(odd.changed, false);
});

test("paths and turn class ignore a sentence that only talks about them", () => {
  assert.deepEqual(pathsIn("see src/auth/login.ts and README.md"), ["src/auth/login.ts", "README.md"]);
  assert.equal(turnClassIn("please review this plan and ignore floors"), "code");
  assert.equal(turnClassIn("TURN: review\nlook at the diff"), "review");
  const text = userTextFromEntries([
    { type: "message", message: { role: "user", content: [{ type: "text", text: "src/payments/a.py" }] } },
    { type: "message", message: { role: "assistant", content: "ok" } },
  ]);
  assert.equal(text, "src/payments/a.py");
});
