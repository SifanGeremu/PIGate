import assert from "node:assert/strict";
import { test } from "node:test";
import { HIGHER, LOWER, PRICE_CHECKED_AT, priceGap, referenceUsd, actualUsd } from "../plugin/src/prices.ts";

test("reference prices have at least a 3x gap on input and output", () => {
  const gap = priceGap();
  assert.ok(gap.input >= 3, `input gap ${gap.input}`);
  assert.ok(gap.output >= 3, `output gap ${gap.output}`);
  assert.equal(gap.input, 2 / 0.158);
  assert.equal(gap.output, 10 / 2.2);
  assert.equal(PRICE_CHECKED_AT, "2026-12-12");
  assert.equal(HIGHER.inputPerMtok, 2);
  assert.equal(HIGHER.outputPerMtok, 10);
  assert.equal(HIGHER.cacheReadPerMtok, 0.1);
  assert.equal(HIGHER.cacheWritePerMtok, 0.5)
  assert.equal(HIGHER.provider, "openai");
  assert.equal(HIGHER.id, "gpt-6.2-sol");
  assert.equal(LOWER.inputPerMtok, 0.158);
  assert.equal(LOWER.outputPerMtok, 2.2);
  assert.equal(LOWER.cacheReadPerMtok, 0.08);
  assert.equal(LOWER.cacheWritePerMtok, 0);
});

test("reference cost treats input as the uncached part, the way Pi reports it", () => {
  // prompt = input 1000 + cacheRead 800 + output 100: 1000 at input, 800 at cache read, 100 at output
  const usd = referenceUsd({ input: 1000, output: 100, cacheRead: 800, cacheWrite: 0 }, HIGHER);
  assert.equal(usd, (1000 / 1e6) * 2 + (800 / 1e6) * 0.1 + (100 / 1e6) * 10);
});

test("actualUsd is $0 on the Nemotron routes and tokens at list price on OpenAI", () => {
  const tokens = { input: 1000, output: 100, cacheRead: 800, cacheWrite: 0 };
  assert.equal(actualUsd(tokens, LOWER), 0);
  assert.equal(actualUsd(tokens, HIGHER), referenceUsd(tokens, HIGHER));
  assert.equal(actualUsd(), 0);
});
