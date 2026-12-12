import { taskListPriceUsd } from "../core/listPrice.ts";
import { HIGHER, referenceUsd } from "../prices.ts";
import type { TraceRecord } from "./traces.ts";

export interface Receipt {
  label: "estimate";
  actual_usd: number;
  reference_usd: number;
  pinned_baseline_reference_usd: number;
  calls: number;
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
  const priced: { model: TraceRecord["model"]; usage: NonNullable<TraceRecord["usage"]> }[] = [];
  for (const record of records) {
    if (record.action === "switch") switches += 1;
    if (!record.usage) continue;
    calls += 1;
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
    `switches: ${receipt.switches}`,
    receipt.note,
  ].join("\n");
}
