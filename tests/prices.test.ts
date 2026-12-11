import assert from "node:assert/strict";
import { test } from "node:test";
import { HIGHER, LOWER, PRICE_CHECKED_AT, priceGap } from "../plugin/src/prices.ts";

test("reference prices have at least a 3x gap on input and output", () => {
  const gap = priceGap();
  assert.ok(gap.input >= 3, `input gap ${gap.input}`);
  assert.ok(gap.output >= 3, `output gap ${gap.output}`);
  assert.equal(gap.input, 9.493670886075948);
  assert.equal(gap.output, 3.4090909090909087);
  assert.equal(PRICE_CHECKED_AT, "2026-12-11");
  assert.equal(HIGHER.inputPerMtok, 1.5);
  assert.equal(HIGHER.outputPerMtok, 7.5);
  assert.equal(HIGHER.cacheReadPerMtok, 0.075);
  assert.equal(HIGHER.cacheWritePerMtok, 0);
  assert.equal(LOWER.inputPerMtok, 0.158);
  assert.equal(LOWER.outputPerMtok, 2.2);
  assert.equal(LOWER.cacheReadPerMtok, 0.08);
  assert.equal(LOWER.cacheWritePerMtok, 0);
});
