import assert from "node:assert/strict";
import { test } from "node:test";
import { referenceUsd } from "../plugin/src/prices.ts";
import { priceFor } from "../plugin/src/core/cost.ts";
import { cacheHitRate, costSplit, median, medianLatencyMs } from "../plugin/src/metrics.ts";
import type { TraceRecord } from "../plugin/src/pi/traces.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./session.ts";

const usage = { input: 1_000, output: 500, cacheRead: 40_000, cacheWrite: 9_000 };

test("the three cost parts add up to the list price", () => {
  const calls = [{ model: HIGHER_MODEL, usage }, { model: LOWER_MODEL, usage }];
  const s = costSplit(calls);
  const total = referenceUsd(usage, priceFor(HIGHER_MODEL)) + referenceUsd(usage, priceFor(LOWER_MODEL));
  assert.ok(Math.abs(s.cachedInput + s.uncachedInput + s.output - total) < 1e-12);
  assert.ok(s.cachedInput > 0 && s.uncachedInput > 0 && s.output > 0);
});

test("cache hit rate is cache reads over all prompt tokens; none gives null", () => {
  assert.equal(cacheHitRate([{ model: HIGHER_MODEL, usage }]), 40_000 / 50_000);
  assert.equal(cacheHitRate([{ model: HIGHER_MODEL, usage: { input: 0, output: 5 } }]), null);
});

test("median handles odd, even and empty; latency is null when no record has latency_ms", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  assert.equal(medianLatencyMs([{ action: "stay" } as TraceRecord]), null);
  assert.equal(medianLatencyMs([{ latency_ms: 10 }, { latency_ms: 30 }] as unknown as TraceRecord[]), 20);
});
