import type { ModelRef } from "./types.ts";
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
