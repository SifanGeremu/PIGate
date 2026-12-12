import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Decision } from "../core/types.ts";

export const TRACE_FIELDS = [
  "decision_id",
  "ts",
  "task_id",
  "turn_index",
  "engine_id",
  "engine_input",
  "engine_output",
  "rule_id",
  "floor_applied",
  "action",
  "model",
  "effort",
  "previous_model",
  "stay_estimate",
  "switch_estimate",
  "switch_losses",
  "subtask_spec",
  "usage",
  "outcome",
  "actual_usd",
  "reference_usd",
  "key_slot",
  "reason",
  "cache",
  "compacted",
  "prefix_known",
  "error",
  "route",
] as const;

export interface UsageReport {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface TraceRecord {
  decision_id: string;
  ts: string;
  task_id: string;
  turn_index: number;
  engine_id: string;
  engine_input: Decision["engineInput"];
  engine_output: Decision["engineOutput"];
  rule_id: string;
  floor_applied: boolean;
  action: Decision["action"];
  model: Decision["model"];
  effort: Decision["effort"];
  previous_model: Decision["model"];
  stay_estimate: Decision["stay"];
  switch_estimate: Decision["switchTo"];
  switch_losses: string[];
  subtask_spec: string | null;
  usage: UsageReport | null;
  outcome: "passed" | "failed" | "unknown" | null;
  actual_usd: number;
  reference_usd: number | null;
  key_slot: string;
  reason: string;
  cache: Decision["cache"];
  compacted: boolean;
  prefix_known: boolean;
  /** Provider error text: the one that caused this decision, or the one this call returned. */
  error: string | null;
  /** The API the call went through: openrouter, nvidia or openai. A route change is a failover, not a switch. */
  route: string;
  /** Post-run (not used in held-out results). Present only when the call runs below its floor. Not in TRACE_FIELDS, so older traces stay valid. */
  /** Post-run (not used in held-out results). Written when agent_before_settle removes a message from Pi's context. */
  context_edit?: { removed_entry_id: string; removed_role: string; removed_stop_reason: string | null; why: string };
  floor_missed?: boolean;
  floor_missed_reason?: string;
}

export function traceFromDecision(
  decision: Decision,
  meta: { decisionId: string; ts: string; taskId: string; turnIndex: number; route?: string },
): TraceRecord {
  const record: TraceRecord = {
    decision_id: meta.decisionId,
    ts: meta.ts,
    task_id: meta.taskId,
    turn_index: meta.turnIndex,
    engine_id: decision.engineId,
    engine_input: decision.engineInput,
    engine_output: decision.engineOutput,
    rule_id: decision.ruleId,
    floor_applied: decision.floorApplied,
    action: decision.action,
    model: decision.model,
    effort: decision.effort,
    previous_model: decision.previous,
    stay_estimate: decision.stay,
    switch_estimate: decision.switchTo,
    switch_losses: decision.switchLosses,
    subtask_spec: decision.subtaskSpec,
    usage: null,
    outcome: null,
    actual_usd: 0,
    reference_usd: null,
    key_slot: decision.keySlot,
    reason: decision.reason,
    cache: decision.cache,
    compacted: decision.compacted,
    prefix_known: decision.prefixKnown,
    error: decision.error,
    route: meta.route ?? decision.model.provider,
  };
  if (decision.floorMissed) {
    record.floor_missed = true;
    record.floor_missed_reason = decision.floorMissed;
  }
  assertTrace(record);
  return record;
}

export function assertTrace(record: TraceRecord): void {
  for (const field of TRACE_FIELDS) {
    if (!(field in record)) throw new Error(`trace missing ${field}`);
  }
  if (typeof record.actual_usd !== "number" || record.actual_usd < 0) throw new Error("actual_usd must be a number >= 0");
}

export function readTraces(path: string): TraceRecord[] {
  try {
    const text = readFileSync(path, "utf8");
    if (!text.trim()) return [];
    return text
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as TraceRecord);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Rewrites the file so each decision stays one line. Fine for one task session. */
export function writeTraces(path: string, records: TraceRecord[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const body = records.map((record) => JSON.stringify(record)).join("\n");
  writeFileSync(path, body.length > 0 ? `${body}\n` : "");
}

export function usageFromUnknown(value: unknown): UsageReport | null {
  if (!value || typeof value !== "object") return null;
  const usage = value as Record<string, unknown>;
  const input = numberOr(usage.input, usage.inputTokens, usage.prompt_tokens);
  const output = numberOr(usage.output, usage.outputTokens, usage.completion_tokens);
  if (input === null || output === null) return null;
  return {
    input,
    output,
    cacheRead: numberOr(usage.cacheRead, usage.cache_read, usage.cachedTokens) ?? 0,
    cacheWrite: numberOr(usage.cacheWrite, usage.cache_write) ?? 0,
  };
}

function numberOr(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

export function attachOutcome(path: string, outcome: TraceRecord["outcome"]): TraceRecord[] {
  const records = readTraces(path).map((record) => ({ ...record, outcome }));
  rmSync(path); // the container wrote this file as another user; the directory is ours, so replace the file
  writeTraces(path, records);
  return records;
}

export function appendRaw(path: string, line: string): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, line.endsWith("\n") ? line : `${line}\n`);
}
