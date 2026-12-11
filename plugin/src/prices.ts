// Published reference prices. Checked 2026-12-11.
// Actual invoices on the free routes are $0. Reference spend uses these list
// rates so a switch has a price. The :free Nemotron page lists $0; that is the
// invoice, not the gap. The gap uses the paid OpenRouter list for the same model.

export const PRICE_CHECKED_AT = "2026-12-11";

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

export const HIGHER: ModelPrice = {
  provider: "google",
  id: "gemini-4-hydrogen",
  referenceId: "gemini-4-hydrogen",
  tier: "higher",
  inputPerMtok: 1.5,
  outputPerMtok: 7.5,
  cacheReadPerMtok: 0.075,
  cacheWritePerMtok: 0,
  source: "https://aistudio.google.com/docs/pricing",
};

export const LOWER: ModelPrice = {
  provider: "openrouter",
  id: "nvidia/nemotron-3-ultra-550b-a55b:free",
  referenceId: "nvidia/nemotron-3-ultra-550b-a55b",
  tier: "lower",
  inputPerMtok: 0.25,
  outputPerMtok: 2,
  cacheReadPerMtok: 0.1,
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
  const cached = tokens.cacheRead ?? 0;
  const written = tokens.cacheWrite ?? 0;
  const uncachedInput = Math.max(0, tokens.input - cached);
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
