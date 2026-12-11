import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_ERROR_STATE, nextErrorAction } from "../plugin/src/keys/errors.ts";
import { applyCurrentKey, loadPool, rotate } from "../plugin/src/keys/pool.ts";

test("413 never retries the same payload", () => {
  const first = nextErrorAction(413, EMPTY_ERROR_STATE, 3);
  const second = nextErrorAction(413, first.state, 3);
  assert.equal(first.action.type, "switch-provider");
  assert.equal(second.action.type, "switch-provider");
});

test("429 backs off, then the next key, then the other provider", () => {
  let state = { ...EMPTY_ERROR_STATE };
  const kinds: string[] = [];
  const delays: number[] = [];
  for (let i = 0; i < 4; i++) {
    const next = nextErrorAction(429, state, 2);
    kinds.push(next.action.type);
    if ("delayMs" in next.action) delays.push(next.action.delayMs);
    state = next.state;
  }
  assert.deepEqual(kinds, ["backoff", "backoff", "next-key", "switch-provider"]);
  assert.deepEqual(delays, [250, 500]);
});

test("503 retries, then another key, then the other provider", () => {
  let state = { ...EMPTY_ERROR_STATE };
  const kinds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const next = nextErrorAction(503, state, 2);
    kinds.push(next.action.type);
    state = next.state;
  }
  assert.deepEqual(kinds, ["retry", "retry", "next-key", "switch-provider"]);
});

test("one key skips straight from backoff to the other provider", () => {
  let state = { ...EMPTY_ERROR_STATE };
  const kinds: string[] = [];
  for (let i = 0; i < 3; i++) {
    const next = nextErrorAction(429, state, 1);
    kinds.push(next.action.type);
    state = next.state;
  }
  assert.deepEqual(kinds, ["backoff", "backoff", "switch-provider"]);
});

test("rotation logs a slot id and not the secret", () => {
  const secret = "sk-test-secret-value";
  const pool = loadPool({ GEMINI_API_KEYS: `${secret},second-key`, OPENROUTER_API_KEY: "or-secret" });
  const env: NodeJS.ProcessEnv = {};
  const first = applyCurrentKey(pool, "google", env);
  const second = rotate(pool, "google");
  applyCurrentKey(pool, "google", env);
  const log = `switched key ${first} -> ${second}`;
  assert.equal(first, "google#0");
  assert.equal(second, "google#1");
  assert.equal(log.includes(secret), false);
  assert.equal(env.GEMINI_API_KEY, "second-key");
});
