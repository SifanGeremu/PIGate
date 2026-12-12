// Reference prices. Checked by hand on 2026-12-12.
// Actual invoices on the free routes are $0. Reference spend uses the rates
// below so a switch has a price. The :free Nemotron route costs $0. That is
// the invoice, not the gap. Nemotron has no single list price. The gap uses
// the lowest listed OpenRouter provider row.

export const PRICE_CHECKED_AT = "2026-12-12";

export interface ModelPrice {
  provider: string;
  id: string;
  /** Paid listing used for the reference price, when `id` is a free route. */
  referenceId: string;
  tier: "lower" | "higher";
  inputPerMtok: number;
  outputPerMtok: number;
  cacheReadPerMtok: number;
  /** Extra on top of input when a cold prefix is written. Google publishes none. */
  cacheWritePerMtok: number;
  source: string;
}

// Gemini 4 Hydrogen. Verified 2026-12-12 from the Google launch post, LiteLLM,
// and Bifrost. The launch-post URL was not recorded. Cache write is $0.
export const HIGHER: ModelPrice = {
  provider: "google",
  id: "gemini-4-hydrogen",
  referenceId: "gemini-4-hydrogen",
  tier: "higher",
  inputPerMtok: 1.5,
  outputPerMtok: 7.5,
  cacheReadPerMtok: 0.075,
  cacheWritePerMtok: 0,
  source:
    "https://models.litellm.ai/models/gemini-4-hydrogen https://www.getmaxim.ai/bifrost/llm-cost-calculator/model/gemini-4-hydrogen",
};

// Lowest listed provider, no single list price.
// OpenRouter's provider table on 2026-12-12 spans $0.158–$0.702 input and
// $2.20–$3.30 output. This row is the low end, plus cache read $0.08.
// The chosen row did not state a cache-write price, so the premium stays $0.
// Alternative, Pi catalog, not used: input $0.60, output $2.40, cache read
// $0.12, cache write $0.
// https://pi.dev/models/openrouter/nvidia-nemotron-3-ultra-550b-a55b
export const LOWER: ModelPrice = {
  provider: "openrouter",
  id: "nvidia/nemotron-3-ultra-550b-a55b:free",
  referenceId: "nvidia/nemotron-3-ultra-550b-a55b",
  tier: "lower",
  inputPerMtok: 0.158,
  outputPerMtok: 2.2,
  cacheReadPerMtok: 0.08,
  cacheWritePerMtok: 0,
  source: "https://openrouter.ai/nvidia/nemotron-3-ultra-550b-a55b",
};

export const PRICES: Record<"lower" | "higher", ModelPrice> = {
  higher: HIGHER,
  lower: LOWER,
};

/** What the provider billed. Free tier and :free routes are $0 in this plugin. */
export function actualUsd(): 0 {
  return 0;
}

export function referenceUsd(
  tokens: { input: number; output: number; cacheRead?: number; cacheWrite?: number },
  price: ModelPrice,
): number {
  // Pi reports `input` WITHOUT the cached tokens: prompt = input + cacheRead + cacheWrite.
  // Seen in Pi 1.9.1 (pi-ai parseChunkUsage) and in the smoke traces. Do not subtract again.
  const cached = tokens.cacheRead ?? 0;
  const written = tokens.cacheWrite ?? 0;
  const uncachedInput = tokens.input;
  return (
    (uncachedInput / 1_000_000) * price.inputPerMtok +
    (cached / 1_000_000) * price.cacheReadPerMtok +
    (written / 1_000_000) * (price.inputPerMtok + price.cacheWritePerMtok) +
    (tokens.output / 1_000_000) * price.outputPerMtok
  );
}

export function priceGap(): { input: number; output: number } {
  return {
    input: HIGHER.inputPerMtok / LOWER.inputPerMtok,
    output: HIGHER.outputPerMtok / LOWER.outputPerMtok,
  };
}
