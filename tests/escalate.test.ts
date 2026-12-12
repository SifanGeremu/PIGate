import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decideEscalation, specTokens } from "../plugin/src/core/escalate.ts";
import { loadPolicy } from "../plugin/src/core/policy.ts";
import { modelKey } from "../plugin/src/core/types.ts";
import { parseSubtaskOutput, subtaskArgs } from "../plugin/src/pi/escalate.ts";
import { HIGHER, referenceUsd } from "../plugin/src/prices.ts";
import { CALL, USER, fakePi, blockOpenAIToolHistory } from "./fakepi.ts";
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

test("a sub-task is refused when off, not Best, on higher, failing, over the ceiling, or at the limit", () => {
  const engine = stub(HIGHER_MODEL, 0.9);
  const cases: [string, Partial<ReturnType<typeof session>>][] = [
    ["off", { routingEnabled: false }],
    ["mode", { mode: "B" }],
    ["higher", { current: HIGHER_MODEL, keySlot: "google#0" }],
    ["failing", { failedTargets: [modelKey(HIGHER_MODEL)] }],
    ["ceiling", { referenceSpendUsd: 5 }],
    ["limit", { subtasksRun: policy.maxSubtasks }],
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
  assert.deepEqual(args.slice(-7), ["--provider", "openai", "--model", "gpt-6.2-sol", "--thinking", "high", SPEC]);
});

const FAKE_CHILD = new URL("./fixtures/fake-pi.sh", import.meta.url).pathname;
const CHILD_USAGE = { input: 2200, output: 130, cacheRead: 900, cacheWrite: 0 };

/** One turn on the lower model with tool calls in the history and a failed tool. */
async function turn(pi: ReturnType<typeof fakePi>, index: number, failed = true) {
  pi.ctx.entries = [failed ? USER : { ...USER, message: { role: "user", content: "tidy the loop module" } }, CALL];
  if (failed) pi.fire("tool_execution_end", { isError: true });
  await pi.fire("turn_start", { turnIndex: index });
  return pi.fire("turn_end", { entries: [], outcome: "completed" }) as Promise<{ entries: { type: string; content: string }[]; continue: boolean } | undefined>;
}

test("a refused step up starts the sub-task at turn end and the result is one appended message", async (t) => {
  blockOpenAIToolHistory(t);
  const pi = fakePi({ PIGATE_PI_COMMAND: FAKE_CHILD });
  pi.fire("session_start");
  const out = await turn(pi, 1);
  assert.equal(out?.continue, true);
  assert.equal(out?.entries.length, 1);
  assert.equal(out?.entries[0].type, "custom_message");
  assert.match(out!.entries[0].content, /Its reply:\n\nfixed it$/);
  const [refused, sub] = pi.traces();
  assert.equal(refused.rule_id, "no-switch-tool-history");
  assert.equal(sub.rule_id, "subtask-escalate");
  assert.equal(sub.action, "subtask");
  assert.deepEqual(sub.usage, CHILD_USAGE);
  assert.equal(sub.reference_usd, referenceUsd(CHILD_USAGE, HIGHER));
  assert.match(sub.subtask_spec!, /fix the race condition in the loop/, "the trace keeps the spec the child received");
  assert.equal(pi.setModelCalls.length, 0, "the main session stayed on the lower model");
});

test("no refused step up, no sub-task", async () => {
  const pi = fakePi({ PIGATE_PI_COMMAND: FAKE_CHILD });
  pi.fire("session_start");
  assert.equal(await turn(pi, 1, false), undefined);
  assert.equal(pi.traces().length, 1);
});

test("a provider failure or latency step up does not start a sub-task", async (t) => {
  blockOpenAIToolHistory(t);
  const pi = fakePi({ PIGATE_PI_COMMAND: FAKE_CHILD });
  pi.fire("session_start");
  pi.ctx.entries = [USER, CALL];
  pi.fire("after_provider_response", { status: 413 }); // first the other route is tried: a failover, not a step up
  await pi.fire("turn_start", { turnIndex: 0 });
  pi.fire("after_provider_response", { status: 413 }); // both routes have failed now
  assert.equal(await turn(pi, 1, false), undefined);
  const refused = pi.traces().at(-1)!;
  assert.equal(refused.rule_id, "no-switch-tool-history");
  assert.match(refused.reason, /was step-up-failure/);
  assert.equal(pi.traces().filter((r) => r.rule_id === "subtask-escalate").length, 0);
});

test("the third sub-task is refused at the policy limit and the trace says why", async (t) => {
  blockOpenAIToolHistory(t);
  const pi = fakePi({ PIGATE_PI_COMMAND: FAKE_CHILD });
  pi.fire("session_start");
  assert.ok(await turn(pi, 1));
  assert.ok(await turn(pi, 2));
  assert.equal(await turn(pi, 3), undefined);
  const last = pi.traces().at(-1)!;
  assert.equal(last.rule_id, "no-subtask");
  assert.match(last.reason, /limit is 2/);
});

test("a failed turn is not handed off", async () => {
  const pi = fakePi({ PIGATE_PI_COMMAND: FAKE_CHILD });
  pi.fire("session_start");
  pi.ctx.entries = [USER, CALL];
  pi.fire("tool_execution_end", { isError: true });
  await pi.fire("turn_start", { turnIndex: 1 });
  assert.equal(await pi.fire("turn_end", { entries: [], outcome: "error" }), undefined);
  assert.equal(pi.traces().length, 1);
});

test("configs A and B never start a sub-task, and no tool is added to Pi's request", async () => {
  for (const PIGATE_MODE of ["A", "B"]) {
    const pi = fakePi({ PIGATE_MODE, PIGATE_PI_COMMAND: FAKE_CHILD });
    pi.fire("session_start");
    assert.equal(await turn(pi, 1), undefined);
    assert.equal(pi.tools.size, 0);
  }
  assert.equal(fakePi().tools.size, 0, "Best registers no tool either");
});
