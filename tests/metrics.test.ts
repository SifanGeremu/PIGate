import assert from "node:assert/strict";
import { test } from "node:test";
import { referenceUsd } from "../plugin/src/prices.ts";
import { priceFor } from "../plugin/src/core/cost.ts";
import { cacheHitRate, costSplit, median, openaiCallMs } from "../plugin/src/metrics.ts";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("median handles odd, even and empty", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
});

test("latency comes from Pi's durationMs on OpenAI calls only; errors and Nemotron calls are skipped; no session is null", () => {
  const runs = mkdtempSync(join(tmpdir(), "pigate-lat-"));
  const dir = join(runs, "A", "x", "harbor", "job1", "trial1", "agent", "pi", "sessions");
  mkdirSync(dir, { recursive: true });
  const msg = (provider: string, durationMs: number, stopReason = "stop") => JSON.stringify({ type: "message", message: { role: "assistant", provider, durationMs, stopReason } });
  writeFileSync(join(dir, "s.jsonl"), [msg("openai", 1000), msg("openai", 3000), msg("openai", 9999, "error"), msg("openrouter", 7000), JSON.stringify({ type: "session" })].join("\n"));
  assert.deepEqual(openaiCallMs(runs, "A", "x"), [1000, 3000]);
  assert.equal(openaiCallMs(runs, "A", "missing"), null);
  assert.equal(median(openaiCallMs(runs, "A", "x")!), 2000);
});
