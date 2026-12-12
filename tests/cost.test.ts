import assert from "node:assert/strict";
import { test } from "node:test";
import { estimate } from "../plugin/src/core/cost.ts";
import { HIGHER, LOWER } from "../plugin/src/prices.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./session.ts";

function close(actual: number | null, expected: number) {
  assert.ok(actual !== null);
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
}

test("at 33k, staying warm on the higher model costs more than a cold switch down (OpenAI output is the big part)", () => {
  const stay = estimate({
    price: HIGHER,
    model: HIGHER_MODEL,
    cache: "warm",
    prefixTokens: 33_000,
    deltaTokens: 0,
    outputTokens: 512,
  });
  const switched = estimate({
    price: LOWER,
    model: LOWER_MODEL,
    cache: "cold",
    prefixTokens: 33_000,
    deltaTokens: 0,
    outputTokens: 512,
  });
  // stay: 33000/1e6*0.1 + 512/1e6*10
  close(stay.usd, 0.0033 + 0.00512);
  close(stay.cacheWritePremiumUsd, 0);
  // switch: 33000/1e6*0.158 + 512/1e6*2.2
  close(switched.usd, 0.0063404);
  assert.ok((stay.usd ?? 0) > (switched.usd ?? 0));
});

test("a cold prefix uses input price plus the write premium, not the cache-read price", () => {
  const cold = estimate({
    price: HIGHER,
    model: HIGHER_MODEL,
    cache: "cold",
    prefixTokens: 33_000,
    deltaTokens: 0,
    outputTokens: 512,
  });
  close(cold.prefixUsd, 0.066); // 33000/1e6*2
  close(cold.cacheWritePremiumUsd, 0.0165); // 33000/1e6*0.5
  close(cold.usd, 0.066 + 0.0165 + 0.00512);
});
