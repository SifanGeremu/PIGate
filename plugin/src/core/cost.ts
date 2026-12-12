import { PRICES, type ModelPrice } from "../prices.ts";
import { routeOfModel } from "./routes.ts";
import type { CacheState, CostEstimate, ModelRef } from "./types.ts";

export interface EstimateInput {
  price: ModelPrice;
  model: ModelRef;
  cache: CacheState;
  prefixTokens: number;
  deltaTokens: number;
  outputTokens: number;
}

function usd(tokens: number, perMtok: number): number {
  return (tokens / 1_000_000) * perMtok;
}

/**
 * Stay on a warm cache bills the prefix at cache-read.
 * A cold prefix (first call, a switch, or a compaction) bills the prefix at
 * input plus the cache-write premium. The premium is $0 where the provider
 * publishes none. Delta tokens are always uncached input. Output is forecast
 * from the policy, then replaced in the trace by the provider's report.
 */
export function estimate(input: EstimateInput): CostEstimate {
  const cold = input.cache === "cold";
  const prefixRate = cold ? input.price.inputPerMtok : input.price.cacheReadPerMtok;
  const writeRate = cold ? input.price.cacheWritePerMtok : 0;
  const prefixUsd = usd(input.prefixTokens, prefixRate);
  const cacheWritePremiumUsd = usd(input.prefixTokens, writeRate);
  const deltaUsd = usd(input.deltaTokens, input.price.inputPerMtok);
  const outputUsd = usd(input.outputTokens, input.price.outputPerMtok);
  return {
    valid: true,
    model: input.model,
    cache: input.cache,
    prefixTokens: input.prefixTokens,
    deltaTokens: input.deltaTokens,
    outputTokens: input.outputTokens,
    prefixUsd,
    deltaUsd,
    outputUsd,
    cacheWritePremiumUsd,
    usd: prefixUsd + cacheWritePremiumUsd + deltaUsd + outputUsd,
  };
}

export function priceFor(model: ModelRef): ModelPrice {
  const price = PRICES[model.tier];
  // one Nemotron price for both routes
  const sameLogicalModel = price?.id === model.id || (model.tier === "lower" && routeOfModel(model) !== null);
  if (!price || !sameLogicalModel) {
    throw new Error(`no reference price for ${model.provider}/${model.id}`);
  }
  return price;
}

export function invalidEstimate(model: ModelRef, cache: CacheState): CostEstimate {
  return {
    valid: false,
    model,
    cache,
    prefixTokens: 0,
    deltaTokens: 0,
    outputTokens: 0,
    prefixUsd: null,
    deltaUsd: null,
    outputUsd: null,
    cacheWritePremiumUsd: null,
    usd: null,
  };
}
