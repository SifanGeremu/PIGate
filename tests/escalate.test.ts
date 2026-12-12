import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decideEscalation, specTokens } from "../plugin/src/core/escalate.ts";
import { loadPolicy } from "../plugin/src/core/policy.ts";
import { modelKey } from "../plugin/src/core/types.ts";
import { parseSubtaskOutput, subtaskArgs } from "../plugin/src/pi/escalate.ts";
import { referenceUsd, HIGHER } from "../plugin/src/prices.ts";
import { CALL, FAILED, USER, fakePi } from "./fakepi.ts";
import { HIGHER_MODEL, LOWER_MODEL, session, stub } from "./session.ts";

const policy = loadPolicy();
const SPEC = "In src/loop.py make run() stop when done is set. Check with pytest tests/test_loop.py.";

test("a sub-task runs when the engine asks for higher, and logs both estimates", () => {
  const decision = decideEscalation(session({ toolCallsInHistory: true }), SPEC, { engine: stub(HIGHER_MODEL, 0.9), policy });
  assert.equal(decision.ruleId, "subtask-escalate");
  assert.equal(decision.action, "subtask");
  assert.equal(decision.model.id, HIGHER_MODEL.id);
  assert.equal(decision.subtaskSpec, SPEC);
  assert.ok(decision.stay.usd !== null && decision.switchTo.usd !== null);
  assert.equal(decision.switchTo.prefixTokens, specTokens(SPEC));
  assert.equal(decision.switchTo.cache, "cold");
  assert.deepEqual(decision.switchLosses, ["main_session_history"]);
});

test("a sub-task is refused when the engine does not advise higher, even if the model asks", () => {
  const decision = decideEscalation(session(), SPEC, { engine: stub(LOWER_MODEL, 0.9), policy });
  assert.equal(decision.ruleId, "no-subtask");
  assert.equal(decision.action, "stay");
  assert.match(decision.reason, /engine does not advise/);
});

test("a floor can make the engine's lower answer a sub-task", () => {
  const decision = decideEscalation(session({ paths: ["payments/charge.ts"] }), SPEC, { engine: stub(LOWER_MODEL), policy });
  assert.equal(decision.ruleId, "subtask-escalate");
  assert.equal(decision.floorApplied, true);
});

test("a sub-task is refused when off, not Best, on higher, failing, or over the ceiling", () => {
  const engine = stub(HIGHER_MODEL, 0.9);
  const cases: [string, Partial<ReturnType<typeof session>>][] = [
    ["off", { routingEnabled: false }],
    ["mode", { mode: "B" }],
    ["higher", { current: HIGHER_MODEL, keySlot: "google#0" }],
    ["failing", { failedTargets: [modelKey(HIGHER_MODEL)] }],
    ["ceiling", { referenceSpendUsd: 5 }],
  ];
  for (const [name, over] of cases) {
    const decision = decideEscalation(session(over), SPEC, { engine, policy });
    assert.equal(decision.ruleId, "no-subtask", name);
  }
});

test("the child's JSON output is summed and its last text returned", () => {
  const out = readFileSync(new URL("./fixtures/fake-pi.sh", import.meta.url), "utf8");
  const result = parseSubtaskOutput(out.replaceAll("echo '", "").replaceAll("'\n", "\n"));
  assert.equal(result.turns, 2);
  assert.equal(result.text, "fixed it");
  assert.deepEqual(result.usage, { input: 2200, output: 130, cacheRead: 900, cacheWrite: 0 });
  assert.equal(result.stopReason, "stop");
  assert.equal(result.error, null);
});

test("a child that ended in a provider error reports it", () => {
  const line = JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], usage: { input: 0, output: 0 }, stopReason: "error", errorMessage: "429" } });
  assert.equal(parseSubtaskOutput(`noise\n${line}\n`).error, "429");
});

test("the child is told the model, provider, high effort, and the spec, and nothing else", () => {
  const args = subtaskArgs(SPEC, HIGHER_MODEL);
  assert.deepEqual(args.slice(-7), ["--provider", "google", "--model", "gemini-4-hydrogen", "--thinking", "high", SPEC]);
});

test("the escalate tool refuses without spawning when the engine says lower", async () => {
  const pi = fakePi({ PIGATE_PI_COMMAND: "/nonexistent" });
  pi.fire("session_start");
  pi.ctx.entries = [{ ...USER, message: { role: "user", content: "fix a typo in the readme" } }, CALL];
  const tool = pi.tools.get("escalate")!;
  const out = (await tool.execute("id", { spec: SPEC }, undefined, undefined, pi.ctx)) as { content: { text: string }[] };
  assert.match(out.content[0].text, /Escalation refused \(no-subtask\)/);
  assert.equal(pi.traces()[0].rule_id, "no-subtask");
});

test("an allowed escalate runs the child, returns its text, and puts its tokens on one record", async () => {
  const pi = fakePi({ PIGATE_PI_COMMAND: new URL("./fixtures/fake-pi.sh", import.meta.url).pathname });
  pi.fire("session_start");
  pi.ctx.entries = [USER, CALL];
  const tool = pi.tools.get("escalate")!;
  const out = (await tool.execute("id", { spec: SPEC }, undefined, undefined, pi.ctx)) as { content: { text: string }[] };
  assert.equal(out.content[0].text, "fixed it");
  const [record] = pi.traces();
  assert.equal(record.rule_id, "subtask-escalate");
  assert.equal(record.action, "subtask");
  assert.deepEqual(record.usage, { input: 2200, output: 130, cacheRead: 900, cacheWrite: 0 });
  assert.equal(record.reference_usd, referenceUsd(record.usage!, HIGHER));
  assert.equal(record.actual_usd, 0);
  assert.equal(pi.setModelCalls.length, 0, "the main session did not change model");
});

test("configs A and B, and the child itself, do not get the escalate tool", () => {
  assert.equal(fakePi({ PIGATE_MODE: "A" }).tools.size, 0);
  assert.equal(fakePi({ PIGATE_MODE: "B" }).tools.size, 0);
  assert.equal(fakePi({ PIGATE_SUBTASK: "1" }).tools.size, 0);
  assert.equal(fakePi().tools.size, 1);
});
