import assert from "node:assert/strict";
import { test } from "node:test";
import { estimate } from "../plugin/src/core/cost.ts";
import { HIGHER, LOWER } from "../plugin/src/prices.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./session.ts";

function close(actual: number | null, expected: number) {
  assert.ok(actual !== null);
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
}

test("warm stay on the higher model is cheaper than a cold switch at 33k", () => {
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
  // stay: 33000/1e6*0.075 + 512/1e6*7.5
  close(stay.usd, 0.006315);
  close(stay.cacheWritePremiumUsd, 0);
  // switch: 33000/1e6*0.158 + 512/1e6*2.2
  close(switched.usd, 0.0063404);
  assert.ok((stay.usd ?? 0) < (switched.usd ?? 0));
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
  close(cold.prefixUsd, 0.0495);
  close(cold.cacheWritePremiumUsd, 0);
  close(cold.usd, 0.05334);
});
