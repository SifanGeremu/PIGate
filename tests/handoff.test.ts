import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHandoffSpec } from "../plugin/src/pi/handoff.ts";

const msg = (message: unknown) => ({ type: "message", message });
const entries = [
  msg({ role: "user", content: "Make run() stop when done is set. Tests: tests/test_loop.py" }),
  msg({ role: "assistant", content: [{ type: "text", text: "Looking." }, { type: "toolCall", name: "edit", arguments: { path: "src/loop.py" } }] }),
  msg({ role: "toolResult", toolName: "edit", content: [{ type: "text", text: "ok" }] }),
  msg({ role: "assistant", content: [{ type: "text", text: "Now the tests." }, { type: "toolCall", name: "bash", arguments: { command: "pytest" } }] }),
  msg({ role: "toolResult", toolName: "bash", isError: true, content: [{ type: "text", text: `${"noise\n".repeat(2000)}FAILED tests/test_loop.py::test_stop` }] }),
];

test("the hand-off holds the task, the edited files, the last results and the last words", () => {
  const spec = buildHandoffSpec(entries);
  assert.match(spec, /Make run\(\) stop when done is set/);
  assert.match(spec, /Files the other agent edited or wrote:\nsrc\/loop\.py/);
  assert.match(spec, /--- bash \(failed\)/);
  assert.match(spec, /FAILED tests\/test_loop\.py::test_stop/);
  assert.match(spec, /Its last message:\nNow the tests\./);
});

test("long output is cut from the front so the end stays", () => {
  const spec = buildHandoffSpec(entries);
  assert.match(spec, /\[cut to the last 2500 characters\]/);
  assert.ok(spec.length < 9000, `spec is ${spec.length} characters`);
});

test("an empty history still gives a usable spec", () => {
  const spec = buildHandoffSpec([]);
  assert.match(spec, /has not edited a file yet/);
  assert.match(spec, /It has no tool results yet/);
});
