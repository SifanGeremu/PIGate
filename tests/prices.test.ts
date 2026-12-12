import assert from "node:assert/strict";
import { test } from "node:test";
import { HIGHER, LOWER, PRICE_CHECKED_AT, priceGap, referenceUsd } from "../plugin/src/prices.ts";

test("reference prices have at least a 3x gap on input and output", () => {
  const gap = priceGap();
  assert.ok(gap.input >= 3, `input gap ${gap.input}`);
  assert.ok(gap.output >= 3, `output gap ${gap.output}`);
  assert.equal(gap.input, 9.493670886075948);
  assert.equal(gap.output, 3.4090909090909087);
  assert.equal(PRICE_CHECKED_AT, "2026-12-12");
  assert.equal(HIGHER.inputPerMtok, 1.5);
  assert.equal(HIGHER.outputPerMtok, 7.5);
  assert.equal(HIGHER.cacheReadPerMtok, 0.075);
  assert.equal(HIGHER.cacheWritePerMtok, 0);
  assert.equal(LOWER.inputPerMtok, 0.158);
  assert.equal(LOWER.outputPerMtok, 2.2);
  assert.equal(LOWER.cacheReadPerMtok, 0.08);
  assert.equal(LOWER.cacheWritePerMtok, 0);
});

test("reference cost treats input as the uncached part, the way Pi reports it", () => {
  // prompt = input 1000 + cacheRead 800 + output 100: 1000 at input, 800 at cache read, 100 at output
  const usd = referenceUsd({ input: 1000, output: 100, cacheRead: 800, cacheWrite: 0 }, HIGHER);
  assert.equal(usd, (1000 / 1e6) * 1.5 + (800 / 1e6) * 0.075 + (100 / 1e6) * 7.5);
});
