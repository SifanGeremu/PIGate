import { HIGHER, referenceUsd } from "../prices.ts";
import type { TraceRecord } from "./traces.ts";

export interface Receipt {
  label: "estimate";
  actual_usd: 0;
  reference_usd: number;
  pinned_baseline_reference_usd: number;
  calls: number;
  switches: number;
  missing_reference: number;
  note: string;
}

const NOTE =
  "estimate. reference_usd sums the reference prices already stored on each call. " +
  "pinned_baseline_reference_usd reprices the provider-reported tokens at Gemini 4 Hydrogen list prices. " +
  "It is not a second run and not money saved.";

export function buildReceipt(records: TraceRecord[]): Receipt {
  let reference = 0;
  let baseline = 0;
  let calls = 0;
  let switches = 0;
  let missing = 0;
  for (const record of records) {
    if (record.action === "switch") switches += 1;
    if (!record.usage) continue;
    calls += 1;
    if (typeof record.reference_usd !== "number") missing += 1;
    else reference += record.reference_usd;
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
  return {
    label: "estimate",
    actual_usd: 0,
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
