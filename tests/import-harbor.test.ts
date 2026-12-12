import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HIGHER, LOWER, referenceUsd } from "../plugin/src/prices.ts";

test("the importer reads a real Harbor trial layout and removes cached tokens from input", () => {
  const dir = mkdtempSync(join(tmpdir(), "pigate-import-"));
  const trial = join(dir, "job", "trial");
  mkdirSync(join(trial, "agent"), { recursive: true });
  // the shape Harbor 0.28.0 wrote for the jsonpickle smoke
  writeFileSync(join(trial, "result.json"), JSON.stringify({ agent_result: { n_input_tokens: 1000, n_cache_tokens: 800, n_output_tokens: 100 }, verifier_result: { rewards: { reward: 1.0 } } }));
  writeFileSync(join(trial, "agent", "trajectory.json"), JSON.stringify({ final_metrics: { extra: { cache_write_tokens: 0 } } }));
  writeFileSync(join(dir, "job", "result.json"), JSON.stringify({ stats: {} }));
  const cwd = mkdtempSync(join(tmpdir(), "pigate-cwd-"));
  const script = new URL("../scripts/import-harbor-run.ts", import.meta.url).pathname;
  const out = spawnSync(process.execPath, ["--experimental-strip-types", script, "B", "task-x", join(dir, "job")], { cwd, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const result = JSON.parse(readFileSync(join(cwd, "runs", "B", "task-x", "result.json"), "utf8"));
  assert.equal(result.passed, true);
  assert.equal(result.input_tokens, 200);
  assert.equal(result.cache_read_tokens, 800);
  assert.equal(result.output_tokens, 100);
  assert.equal(result.reference_usd, referenceUsd({ input: 200, output: 100, cacheRead: 800, cacheWrite: 0 }, LOWER));
  assert.equal(result.actual_usd, 0, "Nemotron is $0");
  const a = spawnSync(process.execPath, ["--experimental-strip-types", script, "A", "task-x", join(dir, "job")], { cwd, encoding: "utf8" });
  assert.equal(a.status, 0, a.stderr);
  const aResult = JSON.parse(readFileSync(join(cwd, "runs", "A", "task-x", "result.json"), "utf8"));
  assert.equal(aResult.actual_usd, referenceUsd({ input: 200, output: 100, cacheRead: 800, cacheWrite: 0 }, HIGHER), "OpenAI is tokens at list price, not 0");
});

test("the importer refuses a run where the provider never answered (zero tokens)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pigate-import-"));
  const trial = join(dir, "job", "trial");
  mkdirSync(join(trial, "agent"), { recursive: true });
  writeFileSync(join(trial, "result.json"), JSON.stringify({ agent_result: { n_input_tokens: 0, n_cache_tokens: 0, n_output_tokens: 0 }, verifier_result: { rewards: { reward: 0.0 } } }));
  writeFileSync(join(trial, "agent", "trajectory.json"), JSON.stringify({ final_metrics: { extra: {} } }));
  const cwd = mkdtempSync(join(tmpdir(), "pigate-cwd-"));
  const script = new URL("../scripts/import-harbor-run.ts", import.meta.url).pathname;
  const out = spawnSync(process.execPath, ["--experimental-strip-types", script, "A", "task-x", join(dir, "job")], { cwd, encoding: "utf8" });
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /never answered/);
});
