import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { priceFor } from "./core/cost.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./core/engines/models.ts";
import type { PricedCall } from "./core/listPrice.ts";
import { readTraces, type TraceRecord } from "./pi/traces.ts";

export const NOT_RECORDED = "not recorded";

export interface Split {
  cachedInput: number;
  uncachedInput: number;
  output: number;
}

/**
 * List price split in three. Same arithmetic as referenceUsd, so the three add up to it.
 * uncached input = fresh input tokens at the input price + cache-write tokens at input price plus the write premium.
 */
export function costSplit(calls: PricedCall[]): Split {
  const split: Split = { cachedInput: 0, uncachedInput: 0, output: 0 };
  for (const { model, usage } of calls) {
    const p = priceFor(model);
    split.cachedInput += ((usage.cacheRead ?? 0) / 1e6) * p.cacheReadPerMtok;
    split.uncachedInput += (usage.input / 1e6) * p.inputPerMtok + ((usage.cacheWrite ?? 0) / 1e6) * (p.inputPerMtok + p.cacheWritePerMtok);
    split.output += (usage.output / 1e6) * p.outputPerMtok;
  }
  return split;
}

/** Calls to price for one run: A and B are one pinned model (run totals); Best is each traced call. */
export function callsFor(
  config: "A" | "B" | "Best",
  totals: PricedCall["usage"],
  trace: TraceRecord[],
): PricedCall[] {
  if (config === "Best") return trace.filter((r) => r.usage).map((r) => ({ model: r.model, usage: r.usage! }));
  return [{ model: config === "A" ? HIGHER_MODEL : LOWER_MODEL, usage: totals }];
}

/** Share of prompt tokens read from cache: cacheRead / (input + cacheRead + cacheWrite). null when there were no prompt tokens. */
export function cacheHitRate(calls: PricedCall[]): number | null {
  let read = 0;
  let prompt = 0;
  for (const { usage } of calls) {
    read += usage.cacheRead ?? 0;
    prompt += usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  }
  return prompt === 0 ? null : read / prompt;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Median per-call latency in ms from `latency_ms` on trace records. No run records it yet, so this is null today. */
export function medianLatencyMs(trace: TraceRecord[]): number | null {
  const values = trace.map((r) => (r as unknown as { latency_ms?: unknown }).latency_ms).filter((v): v is number => typeof v === "number");
  return median(values);
}

/** Seconds from Harbor's trial started_at to finished_at, latest attempt. Includes container setup and the verifier. */
export function wallClockSeconds(runsDir: string, config: string, id: string): number | null {
  const harbor = join(runsDir, config, id, "harbor");
  if (!existsSync(harbor)) return null;
  const job = readdirSync(harbor).sort().pop();
  if (!job) return null;
  for (const trial of readdirSync(join(harbor, job))) {
    const file = join(harbor, job, trial, "result.json");
    if (!existsSync(file)) continue;
    const r = JSON.parse(readFileSync(file, "utf8")) as { started_at?: string; finished_at?: string };
    if (!r.started_at || !r.finished_at) return null;
    const ms = Date.parse(r.finished_at) - Date.parse(r.started_at);
    return Number.isFinite(ms) && ms >= 0 ? ms / 1000 : null;
  }
  return null;
}

/** The plugin trace for one run: traces/<id>.jsonl for Best, runs/<config>/<id>/pigate-traces/<id>.jsonl for A and B. null if absent. */
export function traceOf(dir: string, config: string, id: string): TraceRecord[] | null {
  const path = config === "Best" ? join(dir, "traces", `${id}.jsonl`) : join(dir, "runs", config, id, "pigate-traces", `${id}.jsonl`);
  if (!existsSync(path)) return null;
  return readTraces(path);
}

export const switchCount = (trace: TraceRecord[] | null): number | null => (trace ? trace.filter((r) => r.action === "switch").length : null);

export const usd = (n: number): string => `$${n.toFixed(4)}`;
export const pct = (n: number | null): string => (n === null ? NOT_RECORDED : `${(n * 100).toFixed(1)}%`);
export const secs = (n: number | null): string => (n === null ? NOT_RECORDED : `${Math.round(n)} s`);
export const ms = (n: number | null): string => (n === null ? NOT_RECORDED : `${Math.round(n)} ms`);
