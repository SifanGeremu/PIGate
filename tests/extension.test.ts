import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CALL, FAILED, USER, fakePi, blockOpenAIToolHistory } from "./fakepi.ts";

const GEMINI = "gpt-6.2-sol";
const ERROR = "400 Function call is missing a thought_signature";

async function failedCallAfterSwitch() {
  const pi = fakePi();
  pi.fire("session_start");
  pi.ctx.entries = [USER];
  await pi.fire("turn_start", { turnIndex: 0 });
  assert.equal(pi.setModelCalls.at(-1)?.id, GEMINI, "the first call switched up");
  pi.ctx.entries = [USER, FAILED];
  pi.fire("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: ERROR, usage: { input: 0, output: 0 } } });
  return pi;
}

test("a 400 on the first call after a switch: drop the failed message, go back, mark the target", async () => {
  const pi = await failedCallAfterSwitch();
  const settle = pi.fire("agent_before_settle", { entries: [] }) as { continue: boolean; entries: { type: string; targetId: string; replacement: null }[] };
  assert.equal(settle.continue, true);
  assert.deepEqual(settle.entries, [{ type: "context_edit", targetId: "a2", replacement: null }]);
  assert.equal(pi.fire("agent_before_settle", { entries: [] }), undefined, "one continuation only");

  await pi.fire("turn_start", { turnIndex: 1 });
  assert.equal(pi.setModelCalls.at(-1)?.provider, "openrouter", "went back to the previous model");
  const [failed, edit, back] = pi.traces(); // post-run: the context edit now has its own record between them
  assert.ok(edit.context_edit);
  assert.equal(failed.error, ERROR);
  assert.equal(back.rule_id, "switch-back-on-error");
  assert.equal(back.error, ERROR);
  assert.equal(back.model.provider, "openrouter");

  pi.fire("message_end", { message: { role: "assistant", stopReason: "stop", usage: { input: 10, output: 2 } } });
  await pi.fire("turn_start", { turnIndex: 2 });
  assert.equal(pi.traces()[3].rule_id, "no-switch-target-failing");
  assert.equal(pi.setModelCalls.length, 2, "no third switch");
});

test("a failed call that was not the first after a switch does not trigger the rule", async () => {
  const pi = fakePi();
  pi.fire("session_start");
  pi.ctx.entries = [{ ...USER, message: { role: "user", content: "fix a typo in the readme" } }];
  await pi.fire("turn_start", { turnIndex: 0 });
  assert.equal(pi.setModelCalls.length, 0);
  pi.fire("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: "boom", usage: { input: 0, output: 0 } } });
  assert.equal(pi.fire("agent_before_settle", { entries: [] }), undefined);
  assert.equal(pi.traces()[0].error, "boom");
});

test("a failed call does not mark the cache warm", async () => {
  const pi = await failedCallAfterSwitch();
  await pi.fire("turn_start", { turnIndex: 1 });
  assert.equal(pi.traces()[1].cache, "cold");
});

test("the plugin does not edit Pi's request, and has no signature code", async (t) => {
  blockOpenAIToolHistory(t);
  const pi = fakePi();
  pi.fire("session_start");
  pi.ctx.entries = [USER, CALL];
  await pi.fire("turn_start", { turnIndex: 1 });
  const payload = { messages: [{ role: "user", content: "hi" }] };
  assert.equal(await pi.fire("before_provider_request", { payload }), undefined);
  const files = execFileSync("find", ["plugin/src", "-name", "*.ts"], { encoding: "utf8" }).trim().split("\n");
  for (const file of files) assert.doesNotMatch(readFileSync(file, "utf8"), /skip_thought|thoughtSignature|thought_signature/i, file);
});

test("the adapter reads tool calls from the session and refuses the step up", async (t) => {
  blockOpenAIToolHistory(t);
  const pi = fakePi();
  pi.fire("session_start");
  pi.ctx.entries = [USER, CALL];
  await pi.fire("turn_start", { turnIndex: 1 });
  assert.equal(pi.setModelCalls.length, 0);
  assert.equal(pi.traces()[0].rule_id, "no-switch-tool-history");
});

test("/route-off pins the configured model: higher for Best and A, lower for B", async () => {
  for (const [mode, tier, id] of [["Best", "higher", GEMINI], ["A", "higher", GEMINI], ["B", "lower", "nvidia/nemotron-3-ultra-550b-a55b:free"]] as const) {
    const pi = fakePi({ PIGATE_MODE: mode });
    pi.fire("session_start");
    pi.ctx.entries = [USER];
    if (mode === "A") pi.ctx.model = { provider: "openai", id: GEMINI };
    await pi.commands.get("route-off")!.handler("", pi.ctx);
    await pi.fire("turn_start", { turnIndex: 0 });
    const [record] = pi.traces();
    assert.equal(record.rule_id, "routing-off", mode);
    assert.equal(record.model.tier, tier, mode);
    assert.equal((pi.setModelCalls.at(-1) ?? pi.ctx.model).id, id, mode);
  }
});

test("post-run: agent_before_settle logs a trace record saying which message it removed and why", async () => {
  const pi = await failedCallAfterSwitch();
  const before = pi.traces().length;
  const settle = pi.fire("agent_before_settle", { entries: [] }) as { entries: { targetId: string }[] };
  assert.equal(settle.entries[0].targetId, "a2");
  const records = pi.traces();
  assert.equal(records.length, before + 1);
  const edit = records.at(-1)!;
  assert.deepEqual(
    { id: edit.context_edit?.removed_entry_id, role: edit.context_edit?.removed_role, stop: edit.context_edit?.removed_stop_reason },
    { id: "a2", role: "assistant", stop: "error" },
  );
  assert.match(edit.context_edit!.why, /first call after a switch failed/);
  assert.equal(edit.action, "stay");
  assert.equal(pi.fire("agent_before_settle", { entries: [] }), undefined, "no second edit, no second record");
  assert.equal(pi.traces().length, before + 1);
});
