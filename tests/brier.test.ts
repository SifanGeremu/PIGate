import assert from "node:assert/strict";
import { test } from "node:test";
import { brier, happened, predictions } from "../scripts/brier.ts";
import { readFileSync } from "node:fs";

test("Brier score on a hand-checkable case", () => {
  const p = predictions("| 1 `a-b` | x | 0.5 | y |\n| 2 `c-d` | x | 0.2 | y |\n");
  assert.deepEqual(p, { "a-b": 0.5, "c-d": 0.2 });
  const o = happened("| Scenario | what |\n| --- | --- |\n| `a-b` | it |\n", Object.keys(p));
  assert.deepEqual(o, { "a-b": 1, "c-d": 0 });
  assert.ok(Math.abs(brier(p, o) - 0.145) < 1e-12);
});

test("the real PREDICTIONS.md parses to three scenarios", () => {
  assert.equal(Object.keys(predictions(readFileSync("PREDICTIONS.md", "utf8"))).length, 3);
});
