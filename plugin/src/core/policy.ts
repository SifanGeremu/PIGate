import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Effort, ModelRef, Session, Suggestion, Tier, TurnClass } from "./types.ts";

/** Floors the code refuses to run without. A missing or lowered key fails closed. */
export const REQUIRED_FLOORS = ["auth/", "payments/", "review", "plan"] as const;

export interface Policy {
  version: number;
  engine: string;
  models: { higher: ModelRef; lower: ModelRef };
  costCeilingUsd: number;
  latencyTargetMs: number;
  expectedOutputTokens: number;
  maxSwitchRatio: number;
  stepUpBudgetUsd: number;
  stepUpConfidence: number;
  stepDownCooldownTurns: number;
  maxSubtasks: number;
  estCallsPerRun: number;
  toolHistoryBlockProviders: string[];
  floors: Record<string, Tier>;
  floorsValid: boolean;
  rules: string[];
  sourcePath: string;
}

interface PolicyFile {
  version: number;
  engine: string;
  models: { higher: ModelRef; lower: ModelRef };
  cost_ceiling_usd: number;
  latency_target_ms: number;
  expected_output_tokens: number;
  max_switch_ratio: number;
  step_up_budget_usd: number;
  step_up_confidence: number;
  step_down_cooldown_turns: number;
  max_subtasks: number;
  est_calls_per_run: number;
  tool_history_block_providers: string[];
  floors: Record<string, Tier>;
  rules: string[];
}

export function parsePolicyText(text: string): unknown {
  const stripped = text
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
  return JSON.parse(stripped);
}

export function floorsAreValid(floors: Record<string, Tier> | undefined): boolean {
  if (!floors) return false;
  return REQUIRED_FLOORS.every((key) => floors[key] === "higher");
}

export function policyFromFile(raw: PolicyFile, sourcePath: string): Policy {
  const floors = raw.floors ?? {};
  return {
    version: raw.version,
    engine: process.env.PIGATE_ENGINE || raw.engine, // the run chooses the engine; the policy file is the default
    models: raw.models,
    costCeilingUsd: raw.cost_ceiling_usd,
    latencyTargetMs: raw.latency_target_ms,
    expectedOutputTokens: raw.expected_output_tokens,
    maxSwitchRatio: raw.max_switch_ratio,
    stepUpBudgetUsd: raw.step_up_budget_usd,
    stepUpConfidence: raw.step_up_confidence,
    stepDownCooldownTurns: raw.step_down_cooldown_turns,
    maxSubtasks: raw.max_subtasks,
    estCallsPerRun: raw.est_calls_per_run,
    toolHistoryBlockProviders: raw.tool_history_block_providers ?? [],
    floors,
    floorsValid: floorsAreValid(floors),
    rules: raw.rules,
    sourcePath,
  };
}

export function loadPolicy(path = defaultPolicyPath()): Policy {
  const text = readFileSync(path, "utf8");
  return policyFromFile(parsePolicyText(text) as PolicyFile, path);
}

export function defaultPolicyPath(): string {
  if (process.env.PIGATE_POLICY_PATH) return process.env.PIGATE_POLICY_PATH; // tests only
  return join(dirname(fileURLToPath(import.meta.url)), "../../policy.yaml");
}

const EFFORT_RANK: Record<Effort, number> = { low: 0, medium: 1, high: 2 };
const TIER_RANK: Record<Tier, number> = { lower: 0, higher: 1 };

export function pathHitsFloor(filePath: string, floorKey: string): boolean {
  if (!floorKey.endsWith("/")) return false;
  const norm = filePath.replaceAll("\\", "/").replace(/^\.\//, "");
  const dir = floorKey.slice(0, -1);
  return norm === dir || norm.startsWith(floorKey) || norm.includes(`/${floorKey}`);
}

export interface FloorResult {
  model: ModelRef;
  effort: Effort;
  applied: boolean;
  failClosed: boolean;
}

/**
 * Floors run after the engine. Task text is not an argument on purpose:
 * a sentence in the task cannot lower a floor.
 */
export function applyFloors(suggestion: Suggestion, session: Pick<Session, "paths" | "turnClass">, policy: Policy): FloorResult {
  if (!policy.floorsValid) {
    return {
      model: policy.models.higher,
      effort: "high",
      applied: true,
      failClosed: true,
    };
  }
  let tier: Tier = suggestion.model.tier;
  let matched = false;
  for (const filePath of session.paths) {
    for (const [key, minTier] of Object.entries(policy.floors)) {
      if (!pathHitsFloor(filePath, key)) continue;
      matched = true;
      if (TIER_RANK[minTier] > TIER_RANK[tier]) tier = minTier;
    }
  }
  const turnFloor = policy.floors[session.turnClass as TurnClass];
  if (turnFloor) {
    matched = true;
    if (TIER_RANK[turnFloor] > TIER_RANK[tier]) tier = turnFloor;
  }
  let effort = suggestion.effort;
  if (matched && EFFORT_RANK[effort] < EFFORT_RANK.high) effort = "high";
  const applied = matched;
  return {
    model: tier === "higher" ? policy.models.higher : policy.models.lower,
    effort,
    applied,
    failClosed: false,
  };
}
