import { getEngine } from "./engines/index.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./engines/models.ts";
import type { Engine } from "./engines/interface.ts";
import { estimate, invalidEstimate, priceFor } from "./cost.ts";
import { CACHE_LIFETIME_MS } from "../prices.ts";
import { applyFloors, loadPolicy, type Policy } from "./policy.ts";
import {
  SWITCH_LOSSES,
  engineInputFrom,
  modelKey,
  sameModel,
  type CostEstimate,
  type Decision,
  type Effort,
  type ModelRef,
  type Session,
  type Suggestion,
} from "./types.ts";

export interface DecideOptions {
  engine?: Engine;
  policy?: Policy;
}

const FAILURE_STATUSES = new Set([413, 429, 503]);

function other(model: ModelRef): ModelRef {
  return model.tier === "higher" ? LOWER_MODEL : HIGHER_MODEL;
}

/** Cold if compacted, if the flag says cold, or if the idle gap passed the provider's cache lifetime. The flag is the fallback. */
function cacheOf(session: Session): "warm" | "cold" {
  if (session.compacted || session.cache === "cold") return "cold";
  const life = CACHE_LIFETIME_MS[session.current.provider]?.ms ?? null;
  if (life !== null && session.lastCallAtMs != null && session.nowMs !== undefined && session.nowMs - session.lastCallAtMs > life) return "cold";
  return session.cache;
}

export function quote(model: ModelRef, session: Session, cache: "warm" | "cold", outputTokens: number): CostEstimate {
  return estimate({
    price: priceFor(model),
    model,
    cache,
    prefixTokens: session.prefixKnown ? session.prefixTokens : 0,
    deltaTokens: session.deltaTokens,
    outputTokens,
  });
}

function finish(
  session: Session,
  policy: Policy,
  fields: {
    ruleId: string;
    action: "stay" | "switch";
    model: ModelRef;
    effort: Effort;
    engineId: string;
    engineOutput: Suggestion | null;
    floorApplied: boolean;
    reason: string;
    stay: CostEstimate;
    switchTo: CostEstimate;
    error?: string;
  },
): Decision {
  const switching = fields.action === "switch" && !sameModel(fields.model, session.current);
  return {
    ruleId: fields.ruleId,
    action: switching ? "switch" : "stay",
    model: fields.model,
    effort: fields.effort,
    previous: session.current,
    engineId: fields.engineId,
    engineInput: engineInputFrom(session),
    engineOutput: fields.engineOutput,
    floorApplied: fields.floorApplied,
    stay: fields.stay,
    switchTo: fields.switchTo,
    switchLosses: switching ? [...SWITCH_LOSSES] : [],
    reason: fields.reason,
    cache: cacheOf(session),
    compacted: session.compacted,
    prefixKnown: session.prefixKnown,
    keySlot: session.keySlot,
    actualUsd: 0,
    subtaskSpec: null,
    error: fields.error ?? null,
  };
}

function stayOnError(session: Session, policy: Policy, engineId: string, reason: string): Decision {
  let stay = invalidEstimate(session.current, cacheOf(session));
  let switchTo = invalidEstimate(other(session.current), "cold");
  try {
    stay = quote(session.current, session, cacheOf(session), policy.expectedOutputTokens);
    switchTo = quote(other(session.current), session, "cold", policy.expectedOutputTokens);
  } catch {
    // Leave the invalid estimates. Do not invent a price.
  }
  return finish(session, policy, {
    ruleId: "stay-on-error",
    action: "stay",
    model: session.current,
    effort: "medium",
    engineId,
    engineOutput: null,
    floorApplied: false,
    reason,
    stay,
    switchTo,
  });
}

function underCeiling(session: Session, policy: Policy, switchUsd: number): boolean {
  return session.referenceSpendUsd + switchUsd <= policy.costCeilingUsd;
}

function stepUpPays(policy: Policy, suggestion: Suggestion, stayUsd: number, switchUsd: number): boolean {
  if (switchUsd <= stayUsd * policy.maxSwitchRatio) return true;
  return suggestion.confidence >= policy.stepUpConfidence && switchUsd <= policy.stepUpBudgetUsd;
}

/**
 * Engine, then floors, then switch economics, then the switch guards.
 * A throw stays on the current model. A broken floor steps up to higher.
 */
export function decide(session: Session, options: DecideOptions = {}): Decision {
  let blocks: string[] = [];
  try {
    blocks = (options.policy ?? loadPolicy()).toolHistoryBlockProviders;
  } catch {
    // decideCore reports the unreadable policy and stays. No block list means no tool-history block.
  }
  const decision = guardSwitch(session, decideCore(session, options), blocks);
  try {
    return markFloorMissed(session, decision, options.policy ?? loadPolicy());
  } catch {
    return decision; // an unreadable policy was already reported by decideCore
  }
}

const BELOW_FLOOR_RULES = ["switch-back-on-error", "no-switch-target-failing", "no-switch-tool-history"];

/**
 * Post-run (not used in held-out results). switch-back-on-error runs before the floors and the guards run after them, so
 * either can leave a review/plan/auth/payments call on the lower model. The only model at or above the floor is the
 * higher one, and in all three cases it is the one that failed or is refused, so it cannot be used. Say so in the
 * decision (and so in the trace) instead of doing it silently.
 */
function markFloorMissed(session: Session, decision: Decision, policy: Policy): Decision {
  if (session.mode !== "Best" || !session.routingEnabled) return decision;
  if (decision.model.tier !== "lower" || !BELOW_FLOOR_RULES.includes(decision.ruleId)) return decision;
  const floor = applyFloors({ model: LOWER_MODEL, effort: "medium", confidence: 1, reason: "floor probe" }, session, policy);
  if (floor.model.tier !== "higher") return decision;
  return { ...decision, floorMissed: `${decision.ruleId} keeps this call on the lower model although a floor needs the higher one` };
}

/**
 * Why a switch must not happen, or null.
 * A step up to a provider in policy.tool_history_block_providers (Gemini answers 400 to a tool call it did
 * not sign) waits for a fresh context (a sub-task). OpenAI is not listed: the 12 Dec 2026 smoke
 * (evidence/smoke-openai/) showed gpt-6.2-sol accepts Nemotron's tool call and result.
 */
function blockedSwitch(session: Session, decision: Decision, blockProviders: string[]): { ruleId: string; reason: string } | null {
  if (session.failedTargets.includes(modelKey(decision.model))) {
    return {
      ruleId: "no-switch-target-failing",
      reason: `${modelKey(decision.model)} failed its first call after an earlier switch; it is not a target again this session`,
    };
  }
  if (
    session.toolCallsInHistory &&
    decision.model.tier === "higher" &&
    session.current.tier === "lower" &&
    decision.model.provider !== session.current.provider &&
    blockProviders.includes(decision.model.provider)
  ) {
    return {
      ruleId: "no-switch-tool-history",
      reason: "tool calls are in the history and the other provider rejects tool calls it did not sign; escalate with a sub-task",
    };
  }
  return null;
}

/** Runs on every decision, whichever rule asked for the switch. Going back after an error is exempt. */
function guardSwitch(session: Session, decision: Decision, blockProviders: string[]): Decision {
  if (decision.action !== "switch" || decision.ruleId === "switch-back-on-error") return decision;
  const blocked = blockedSwitch(session, decision, blockProviders);
  if (!blocked) return decision;
  return {
    ...decision,
    ruleId: blocked.ruleId,
    action: "stay",
    model: session.current,
    switchLosses: [],
    reason: `${blocked.reason} (was ${decision.ruleId})`,
    wasRule: decision.ruleId,
  };
}

function decideCore(session: Session, options: DecideOptions = {}): Decision {
  let policy: Policy;
  try {
    policy = options.policy ?? loadPolicy();
  } catch (error) {
    return stayOnError(
      session,
      { expectedOutputTokens: 512 } as Policy,
      "none",
      `policy: ${(error as Error).message}`,
    );
  }
  if (!session.routingEnabled) {
    const target = session.offModel ?? session.current;
    return pinned(session, policy, "routing-off", target, sameModel(target, session.current) ? "routing is off" : "routing is off: pinned to the model the configuration names");
  }
  if (session.mode === "A") {
    return pinned(session, policy, "pinned-higher", policy.models.higher, "config A pins the higher model");
  }
  if (session.mode === "B") {
    return pinned(session, policy, "pinned-lower", policy.models.lower, "config B pins the lower model");
  }
  if (session.switchError) {
    return switchBack(session, policy, session.switchError);
  }

  if (!policy.floorsValid) {
    return floorFailClosed(session, policy);
  }

  let engine: Engine;
  try {
    engine = options.engine ?? getEngine(policy.engine);
  } catch (error) {
    return stayOnError(session, policy, "none", `engine: ${(error as Error).message}`);
  }

  let suggestion: Suggestion;
  try {
    suggestion = engine.suggest(session);
  } catch (error) {
    return stayOnError(session, policy, engine.id, `engine threw: ${(error as Error).message}`);
  }

  let floored;
  try {
    floored = applyFloors(suggestion, session, policy);
  } catch (error) {
    return stayOnError(session, policy, engine.id, `floor threw: ${(error as Error).message}`);
  }

  if (floored.failClosed) {
    return floorFailClosed(session, policy, engine.id, suggestion);
  }

  let candidate = floored.model;
  let effort = floored.effort;
  const failed = session.lastStatus !== null && FAILURE_STATUSES.has(session.lastStatus);
  if (failed) {
    const raised = other(session.current);
    const again = applyFloors({ ...suggestion, model: raised, effort }, session, policy);
    candidate = again.model;
    effort = again.effort;
  }

  const slow = session.lastLatencyMs !== null && session.lastLatencyMs > policy.latencyTargetMs;
  let becauseLatency = false;
  if (slow && session.current.tier === "lower") {
    if (candidate.tier === "lower") {
      candidate = policy.models.higher;
      effort = "high";
    }
    becauseLatency = true;
  }

  return priced(
    session,
    policy,
    engine,
    suggestion,
    candidate,
    effort,
    floored.applied,
    null,
    null,
    failed,
    becauseLatency,
  );
}

function floorFailClosed(session: Session, policy: Policy, engineId = "none", suggestion: Suggestion | null = null): Decision {
  let stay = invalidEstimate(session.current, cacheOf(session));
  let switchTo = invalidEstimate(policy.models.higher, "cold");
  try {
    stay = quote(session.current, session, cacheOf(session), policy.expectedOutputTokens);
    const target = policy.models.higher;
    switchTo = sameModel(target, session.current)
      ? quote(other(session.current), session, "cold", policy.expectedOutputTokens)
      : quote(target, session, "cold", policy.expectedOutputTokens);
  } catch {
    // Still leave the lower tier. A missing floor must not stay there.
  }
  return finish(session, policy, {
    ruleId: "floor-fail-closed",
    action: sameModel(policy.models.higher, session.current) ? "stay" : "switch",
    model: policy.models.higher,
    effort: "high",
    engineId,
    engineOutput: suggestion,
    floorApplied: true,
    reason: "a required floor is missing or lowered; using the higher tier",
    stay,
    switchTo,
  });
}

/** The first call after a switch returned a provider error. Go back to the model that worked. */
function switchBack(session: Session, policy: Policy, failure: NonNullable<Session["switchError"]>): Decision {
  const back = failure.previous;
  let stay = invalidEstimate(session.current, cacheOf(session));
  let switchTo = invalidEstimate(back, "cold");
  try {
    stay = quote(session.current, session, cacheOf(session), policy.expectedOutputTokens);
    switchTo = quote(back, session, "cold", policy.expectedOutputTokens);
  } catch {
    // Go back anyway. A missing price must not keep us on a model that just failed.
  }
  return finish(session, policy, {
    ruleId: "switch-back-on-error",
    action: sameModel(back, session.current) ? "stay" : "switch",
    model: back,
    effort: back.tier === "higher" ? "high" : "medium",
    engineId: "none",
    engineOutput: null,
    floorApplied: false,
    reason: `first call on ${modelKey(session.current)} after a switch failed; back to ${modelKey(back)} and ${modelKey(session.current)} is marked failing`,
    stay,
    switchTo,
    error: failure.message,
  });
}

function pinned(session: Session, policy: Policy, ruleId: string, model: ModelRef, reason: string): Decision {
  let stay = invalidEstimate(session.current, cacheOf(session));
  let switchTo = invalidEstimate(model, "cold");
  try {
    stay = quote(session.current, session, cacheOf(session), policy.expectedOutputTokens);
    switchTo = sameModel(model, session.current)
      ? quote(other(session.current), session, "cold", policy.expectedOutputTokens)
      : quote(model, session, "cold", policy.expectedOutputTokens);
  } catch (error) {
    return stayOnError(session, policy, "none", `estimate threw: ${(error as Error).message}`);
  }
  return finish(session, policy, {
    ruleId,
    action: sameModel(model, session.current) ? "stay" : "switch",
    model,
    effort: model.tier === "higher" ? "high" : "medium",
    engineId: "none",
    engineOutput: null,
    floorApplied: false,
    reason,
    stay,
    switchTo,
  });
}

function priced(
  session: Session,
  policy: Policy,
  engine: Engine,
  suggestion: Suggestion,
  candidate: ModelRef,
  effort: Effort,
  floorApplied: boolean,
  forcedRule: string | null,
  forcedReason: string | null,
  failed = false,
  becauseLatency = false,
): Decision {
  let stay: CostEstimate;
  let switchTo: CostEstimate;
  try {
    stay = quote(session.current, session, cacheOf(session), policy.expectedOutputTokens);
    const alt = sameModel(candidate, session.current) ? other(session.current) : candidate;
    const altCache = sameModel(alt, session.current) ? cacheOf(session) : "cold";
    switchTo = quote(alt, session, altCache, policy.expectedOutputTokens);
  } catch (error) {
    return stayOnError(session, policy, engine.id, `estimate threw: ${(error as Error).message}`);
  }

  if (forcedRule) {
    return finish(session, policy, {
      ruleId: forcedRule,
      action: sameModel(candidate, session.current) ? "stay" : "switch",
      model: candidate,
      effort,
      engineId: engine.id,
      engineOutput: suggestion,
      floorApplied,
      reason: forcedReason ?? forcedRule,
      stay,
      switchTo,
    });
  }

  if (sameModel(candidate, session.current)) {
    const effortOnly = floorApplied && effort !== suggestion.effort;
    return finish(session, policy, {
      ruleId: failed ? "no-switch-floor-holds" : effortOnly ? "floor-effort" : "no-switch-same",
      action: "stay",
      model: candidate,
      effort,
      engineId: engine.id,
      engineOutput: suggestion,
      floorApplied,
      reason: failed
        ? "the provider failed, and the floor keeps this tier"
        : effortOnly
          ? "floor raised effort; model stays"
          : "engine and floor agree with the current model",
      stay,
      switchTo,
    });
  }

  const switchUsd = switchTo.usd ?? Number.POSITIVE_INFINITY;
  const stayUsd = stay.usd ?? Number.POSITIVE_INFINITY;
  const steppingUp = candidate.tier === "higher" && session.current.tier === "lower";

  if (!underCeiling(session, policy, switchUsd) && !floorApplied && !failed) {
    return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-ceiling", "the switch would pass the task cost ceiling");
  }

  if (steppingUp && floorApplied) {
    return switchDecision(session, policy, engine, suggestion, candidate, effort, true, stay, switchTo, "step-up-floor", "floor raised the tier after the engine answered");
  }
  if (steppingUp && failed) {
    return switchDecision(session, policy, engine, suggestion, candidate, effort, floorApplied, stay, switchTo, "step-up-failure", `provider status ${session.lastStatus} on the lower tier`);
  }
  if (steppingUp && becauseLatency) {
    if (!session.prefixKnown) {
      return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-cost", "prefix size is unknown, so the slow call is not switched");
    }
    if (!underCeiling(session, policy, switchUsd)) {
      return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-ceiling", "the slow call would pass the task cost ceiling");
    }
    return switchDecision(session, policy, engine, suggestion, candidate, effort, floorApplied, stay, switchTo, "step-up-latency", `last call ${session.lastLatencyMs}ms exceeded ${policy.latencyTargetMs}ms`);
  }
  if (steppingUp && !session.prefixKnown) {
    return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-cost", "prefix size is unknown, so the switch is not priced");
  }
  if (steppingUp && stepUpPays(policy, suggestion, stayUsd, switchUsd) && underCeiling(session, policy, switchUsd)) {
    return switchDecision(session, policy, engine, suggestion, candidate, effort, floorApplied, stay, switchTo, "step-up-engine", "engine asked for higher and the switch is inside the budget or the ratio");
  }
  if (steppingUp) {
    return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-cost", "switch costs more than the budget and the stay ratio");
  }

  // Stepping down.
  if (session.toolFailed || failed) {
    return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-failure", "a failure is not a reason to leave a warm higher tier");
  }
  if (session.sinceStepUp < policy.stepDownCooldownTurns) {
    return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-cooldown", `stepped up ${session.sinceStepUp} turns ago; cooldown is ${policy.stepDownCooldownTurns}`);
  }
  if (!session.prefixKnown) {
    return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-cost", "prefix size is unknown, so the switch is not priced");
  }
  if (switchUsd < stayUsd && underCeiling(session, policy, switchUsd)) {
    return switchDecision(session, policy, engine, suggestion, candidate, effort, floorApplied, stay, switchTo, "step-down", "cold switch is cheaper than staying, and nothing just failed");
  }
  return stayDecision(session, policy, engine, suggestion, effort, floorApplied, stay, switchTo, "no-switch-cost", "cold switch is not cheaper than staying");
}

function stayDecision(
  session: Session,
  policy: Policy,
  engine: Engine,
  suggestion: Suggestion,
  effort: Effort,
  floorApplied: boolean,
  stay: CostEstimate,
  switchTo: CostEstimate,
  ruleId: string,
  reason: string,
): Decision {
  return finish(session, policy, {
    ruleId,
    action: "stay",
    model: session.current,
    effort,
    engineId: engine.id,
    engineOutput: suggestion,
    floorApplied,
    reason,
    stay,
    switchTo,
  });
}

function switchDecision(
  session: Session,
  policy: Policy,
  engine: Engine,
  suggestion: Suggestion,
  candidate: ModelRef,
  effort: Effort,
  floorApplied: boolean,
  stay: CostEstimate,
  switchTo: CostEstimate,
  ruleId: string,
  reason: string,
): Decision {
  return finish(session, policy, {
    ruleId,
    action: "switch",
    model: candidate,
    effort,
    engineId: engine.id,
    engineOutput: suggestion,
    floorApplied,
    reason,
    stay,
    switchTo,
  });
}
