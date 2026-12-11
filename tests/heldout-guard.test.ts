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
