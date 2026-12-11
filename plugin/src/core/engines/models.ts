import { HIGHER, LOWER } from "../../prices.ts";
import type { ModelRef } from "../types.ts";

export const HIGHER_MODEL: ModelRef = {
  provider: HIGHER.provider,
  id: HIGHER.id,
  tier: "higher",
};

export const LOWER_MODEL: ModelRef = {
  provider: LOWER.provider,
  id: LOWER.id,
  tier: "lower",
};
