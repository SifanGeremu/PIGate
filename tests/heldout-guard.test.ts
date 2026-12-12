import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("the held-out runner stops before Harbor when predictions or the list are missing", () => {
  const env = { ...process.env, GEMINI_API_KEY: "", GOOGLE_API_KEY: "", OPENROUTER_API_KEY: "" };
  const result = spawnSync("bash", ["scripts/run-heldout.sh", "Best"], { encoding: "utf8", env });
  assert.notEqual(result.status, 0);
  const text = `${result.stdout}${result.stderr}`;
  assert.match(text, /PREDICTIONS.md is not committed|HELDOUT.md is not in the repo|Set GEMINI_API_KEY/);
});

test("the held-out runner refuses the tuning engine and PIGATE_TUNING", () => {
  const base = { ...process.env, GEMINI_API_KEY: "x", OPENROUTER_API_KEY: "x" };
  for (const extra of [{ PIGATE_ENGINE: "tuning-force-step-up" }, { PIGATE_TUNING: "1" }]) {
    const result = spawnSync("bash", ["scripts/run-heldout.sh", "Best"], { encoding: "utf8", env: { ...base, ...extra } });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}${result.stderr}`, /only the rules or heuristic engine|PREDICTIONS.md is not committed|HELDOUT.md is not in the repo/);
  }
});
