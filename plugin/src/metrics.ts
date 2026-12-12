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

/**
 * Pi's own per-call duration (`durationMs` on each assistant message in the Pi session file) for OpenAI calls, latest attempt.
 * Errored calls are skipped. Nemotron calls are left out on purpose: the plugin paced them (5 s apart) and the waits
 * cannot be matched to single calls (`pace nemotron` lines are written only when a wait happened and early attempts had none),
 * so a Nemotron duration cannot be given without the wait in it. OpenAI calls were never paced.
 * Returns null when the run has no session file; [] when it has none from OpenAI.
 */
export function openaiCallMs(runsDir: string, config: string, id: string): number[] | null {
  return callMs(runsDir, config, id, (provider) => provider === "openai");
}

/**
 * Same, for the Nemotron routes (openrouter, nvidia). Post-run. These runs were paced, and Pi's durationMs may include
 * the pacing wait on calls that had one; the waits cannot be matched to calls. `paced` is true when the run's pi.txt
 * has any `pace nemotron` line; an unpaced run's durations are exact.
 */
export function nemotronCallMs(runsDir: string, config: string, id: string): { ms: number[]; paced: boolean } | null {
  const ms = callMs(runsDir, config, id, (provider) => provider === "openrouter" || provider === "nvidia");
  if (ms === null) return null;
  const harbor = join(runsDir, config, id, "harbor");
  const job = readdirSync(harbor).sort().pop()!;
  const paced = readdirSync(join(harbor, job)).some((trial) => {
    const file = join(harbor, job, trial, "agent", "pi.txt");
    return existsSync(file) && readFileSync(file, "utf8").includes("pace nemotron");
  });
  return { ms, paced };
}

function callMs(runsDir: string, config: string, id: string, wanted: (provider: string) => boolean): number[] | null {
  const harbor = join(runsDir, config, id, "harbor");
  if (!existsSync(harbor)) return null;
  const job = readdirSync(harbor).sort().pop();
  if (!job) return null;
  const out: number[] = [];
  let seen = false;
  for (const trial of readdirSync(join(harbor, job))) {
    const dir = join(harbor, job, trial, "agent", "pi", "sessions");
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".jsonl"))) {
      seen = true;
      for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
        if (!line.includes('"durationMs"')) continue;
        const m = (JSON.parse(line) as { message?: { role?: string; provider?: string; stopReason?: string; durationMs?: unknown } }).message;
        if (m?.role === "assistant" && m.provider !== undefined && wanted(m.provider) && m.stopReason !== "error" && typeof m.durationMs === "number") out.push(m.durationMs);
      }
    }
  }
  return seen ? out : null;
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
