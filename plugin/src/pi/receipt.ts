import { taskListPriceUsd } from "../core/listPrice.ts";
import { HIGHER, referenceUsd } from "../prices.ts";
import type { TraceRecord } from "./traces.ts";

export interface Receipt {
  label: "estimate";
  actual_usd: number;
  reference_usd: number;
  pinned_baseline_reference_usd: number;
  calls: number;
  /** Calls per model id, counted from the records that reported usage. */
  model_mix: Record<string, number>;
  /** cache-read tokens over all prompt tokens (input + cache read + cache write); null with no prompt tokens. */
  cache_hit_rate: number | null;
  switches: number;
  missing_reference: number;
  note: string;
}

const NOTE =
  "estimate. reference_usd is the sum of each call at that call's own model list price. " +
  "It is computed, not paid. actual_usd is the OpenAI part: provider-reported tokens at OpenAI list price (the response has no dollars); the Nemotron routes are $0. " +
  "pinned_baseline_reference_usd reprices the provider-reported tokens at the pinned higher-tier model's list prices (policy v5: OpenAI gpt-6.2-sol). " +
  "It is not a second run and not money saved.";

export function buildReceipt(records: TraceRecord[]): Receipt {
  let baseline = 0;
  let calls = 0;
  let actual = 0;
  let switches = 0;
  let cacheRead = 0;
  let prompt = 0;
  const mix: Record<string, number> = {};
  const priced: { model: TraceRecord["model"]; usage: NonNullable<TraceRecord["usage"]> }[] = [];
  for (const record of records) {
    if (record.action === "switch") switches += 1;
    if (!record.usage) continue;
    calls += 1;
    mix[record.model.id] = (mix[record.model.id] ?? 0) + 1;
    cacheRead += record.usage.cacheRead;
    prompt += record.usage.input + record.usage.cacheRead + record.usage.cacheWrite;
    actual += record.actual_usd;
    priced.push({ model: record.model, usage: record.usage });
    baseline += referenceUsd(
      {
        input: record.usage.input,
        output: record.usage.output,
        cacheRead: record.usage.cacheRead,
        cacheWrite: record.usage.cacheWrite,
      },
      HIGHER,
    );
  }
  const list = taskListPriceUsd(priced);
  const reference = list.usd;
  const missing = list.missing;
  return {
    label: "estimate",
    actual_usd: actual,
    reference_usd: reference,
    pinned_baseline_reference_usd: baseline,
    calls,
    model_mix: mix,
    cache_hit_rate: prompt === 0 ? null : cacheRead / prompt,
    switches,
    missing_reference: missing,
    note: NOTE,
  };
}

export function formatReceipt(receipt: Receipt): string {
  return [
    `Receipt (${receipt.label})`,
    `actual spend: $${receipt.actual_usd}`,
    `reference spend: $${receipt.reference_usd}`,
    `pinned higher-tier baseline (estimate): $${receipt.pinned_baseline_reference_usd}`,
    `calls with usage: ${receipt.calls}`,
    `model mix (calls): ${Object.entries(receipt.model_mix).map(([id, n]) => `${id} ${n}`).join(", ") || "none"}`,
    `cache hit rate: ${receipt.cache_hit_rate === null ? "n/a" : `${(receipt.cache_hit_rate * 100).toFixed(1)}%`}`,
    `switches: ${receipt.switches}`,
    receipt.note,
  ].join("\n");
}
