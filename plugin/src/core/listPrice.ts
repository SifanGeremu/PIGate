import type { ModelRef } from "./types.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./engines/models.ts";
import { priceFor } from "./cost.ts";
import { referenceUsd } from "../prices.ts";

export interface PricedCall {
  model: ModelRef;
  usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}

/** Sum of each call at that call's own published list price. */
export function taskListPriceUsd(calls: PricedCall[]): { usd: number; missing: number } {
  let usd = 0;
  let missing = 0;
  for (const call of calls) {
    try {
      usd += referenceUsd(call.usage, priceFor(call.model));
    } catch {
      missing += 1;
    }
  }
  return { usd, missing };
}

/**
 * One list-price total for a run.
 * A and B are one pinned model. Best is the sum of the trace's calls.
 * Best with no calls throws, so a lower-list total is not written beside it.
 */
export function referenceForConfig(
  config: "A" | "B" | "Best",
  totals: PricedCall["usage"],
  calls: PricedCall[] = [],
): number {
  if (config === "Best") {
    if (calls.length === 0) throw new Error("Best run has no per-call usage");
    const priced = taskListPriceUsd(calls);
    if (priced.missing > 0) throw new Error("Best run has a call with no list price");
    return priced.usd;
  }
  const model = config === "A" ? HIGHER_MODEL : LOWER_MODEL;
  return taskListPriceUsd([{ model, usage: totals }]).usd;
}
