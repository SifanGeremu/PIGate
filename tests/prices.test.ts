import assert from "node:assert/strict";
import { test } from "node:test";
import { HIGHER, LOWER, PRICE_CHECKED_AT, priceGap } from "../plugin/src/prices.ts";

test("reference prices have at least a 3x gap on input and output", () => {
  const gap = priceGap();
  assert.ok(gap.input >= 3, `input gap ${gap.input}`);
  assert.ok(gap.output >= 3, `output gap ${gap.output}`);
  assert.equal(gap.input, 6);
  assert.equal(gap.output, 3.75);
  assert.equal(PRICE_CHECKED_AT, "2026-12-11");
  assert.equal(HIGHER.inputPerMtok, 1.5);
  assert.equal(HIGHER.outputPerMtok, 7.5);
  assert.equal(LOWER.inputPerMtok, 0.25);
  assert.equal(LOWER.outputPerMtok, 2);
});
