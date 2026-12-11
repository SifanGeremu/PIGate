import assert from "node:assert/strict";
import { test } from "node:test";
import { compactionMarks, rebindAfterKeyRotation, toolFailedFromEvent } from "../plugin/src/pi/signals.ts";

test("a failed tool is caught without isError", () => {
  assert.equal(toolFailedFromEvent({ isError: true }), true);
  assert.equal(toolFailedFromEvent({ isError: false, result: { details: { exitCode: 1 } } }), true);
  assert.equal(toolFailedFromEvent({ result: { content: "stdout\nExit code: 2\n" } }), true);
  assert.equal(toolFailedFromEvent({ isError: false, result: { content: "Exit code: 0\n" } }), false);
  assert.equal(toolFailedFromEvent({ result: { content: "the word error is not a failure" } }), false);
  assert.equal(toolFailedFromEvent(null), false);
});

test("a compaction entry counts even when the hook did not run", () => {
  assert.equal(compactionMarks([]), 0);
  assert.equal(compactionMarks([{ type: "message" }, { type: "compaction" }]), 1);
  const seen = compactionMarks([{ type: "compaction" }]);
  const again = compactionMarks([{ type: "compaction" }, { type: "message" }]);
  assert.equal(again > seen, false);
  const later = compactionMarks([{ type: "compaction" }, { type: "compaction", compactionEntry: {} }]);
  assert.equal(later > seen, true);
});

test("a key rotation asks for a client rebuild and a provider switch does not", () => {
  assert.equal(rebindAfterKeyRotation("next-key"), true);
  assert.equal(rebindAfterKeyRotation("switch-provider"), false);
  assert.equal(rebindAfterKeyRotation("backoff"), false);
});
