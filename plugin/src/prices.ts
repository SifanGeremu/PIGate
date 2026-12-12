// Reference prices. Checked by hand on 2026-12-12.
// Actual spend on the free routes is $0. Reference spend uses the rates
// below so a switch has a price. The :free Nemotron route costs $0. That is
// the invoice, not the gap. Nemotron has no single list price. The gap uses
// the lowest listed OpenRouter provider row.

export const PRICE_CHECKED_AT = "2026-12-12";

/**
 * Provider prompt-cache lifetimes. Post-run (not used in held-out results). TO CONFIRM: these are not verified
 * lifetimes. The OpenAI pricing page lists a "30-minute cache write" price, so 30 minutes is used as the lifetime until
 * someone confirms how long a cached prefix really lasts. For Nemotron on OpenRouter/NVIDIA no lifetime is known to us,
 * so ms is null and decide() falls back to the warm/cold flag.
 */
export const CACHE_LIFETIME_MS: Record<string, { ms: number | null; source: string; status: "to confirm" }> = {
  openai: { ms: 30 * 60 * 1000, source: "https://developers.openai.com/api/docs/pricing", status: "to confirm" },
  openrouter: { ms: null, source: "https://openrouter.ai/nvidia/nemotron-3-ultra-550b-a55b (no lifetime stated)", status: "to confirm" },
  nvidia: { ms: null, source: "https://build.nvidia.com/ (no lifetime stated)", status: "to confirm" },
};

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

// OpenAI gpt-6.2-sol, standard processing. Read on 2026-12-12 from OpenAI's own page
// https://developers.openai.com/api/docs/pricing : input $2.00, cached input $0.10,
// output $10.00, 30-minute cache write $2.50 (so $0.50 on top of input).
// The same numbers are in Pi 1.9.1's bundled catalog for provider "openai".
// Why not gpt-5.4: OpenAI's pricing page does not list it, so its price could not be
// confirmed there. See MODEL_POOL.md. Gemini 4 Hydrogen was the higher tier until
// policy v4 and was dropped (free quota 20 requests a day). Old runs say so.
export const HIGHER: ModelPrice = {
  provider: "openai",
  id: "gpt-6.2-sol",
  referenceId: "gpt-6.2-sol",
  tier: "higher",
  inputPerMtok: 2,
  outputPerMtok: 10,
  cacheReadPerMtok: 0.1,
  cacheWritePerMtok: 0.5,
  source: "https://developers.openai.com/api/docs/pricing",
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

/**
 * Spend. OpenAI is paid: its response has token counts, not dollars, so this is the
 * provider-reported tokens at OpenAI's list price. The Nemotron routes are free
 * credits or free tier here, so they are $0.
 */
export function actualUsd(
  tokens?: { input: number; output: number; cacheRead?: number; cacheWrite?: number },
  price?: ModelPrice,
): number {
  if (!tokens || !price || price.provider !== "openai") return 0;
  return referenceUsd(tokens, price);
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
