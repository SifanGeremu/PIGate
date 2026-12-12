import { estimate, invalidEstimate, priceFor } from "./cost.ts";
import { quote } from "./decide.ts";
import { getEngine } from "./engines/index.ts";
import type { Engine } from "./engines/interface.ts";
import { applyFloors, loadPolicy, type Policy } from "./policy.ts";
import { engineInputFrom, modelKey, type Decision, type Session } from "./types.ts";

/** Rough token count for a spec: four characters a token. An estimate, and logged as one. */
export function specTokens(spec: string): number {
  return Math.ceil(spec.length / 4);
}

/**
 * Should a sub-task on the higher model run? Same split as a switch: the engine advises,
 * floors apply after it, then the policy checks the price. The sub-task starts cold with
 * only the spec as its prefix, so it never carries tool calls the other provider cannot read.
 */
export function decideEscalation(session: Session, spec: string, options: { engine?: Engine; policy?: Policy } = {}): Decision {
  const policy = options.policy ?? loadPolicy();
  const engine = options.engine ?? getEngine(policy.engine);
  const higher = policy.models.higher;
  const suggestion = engine.suggest(session);
  const floored = applyFloors(suggestion, session, policy);
  const tokens = specTokens(spec);
  const stay = quote(session.current, session, session.cache, policy.expectedOutputTokens);
  const run = estimate({
    price: priceFor(higher),
    model: higher,
    cache: "cold",
    prefixTokens: tokens,
    deltaTokens: 0,
    outputTokens: policy.expectedOutputTokens,
  });
  const runUsd = run.usd ?? Number.POSITIVE_INFINITY;

  let why: string | null = null;
  if (!session.routingEnabled || session.mode !== "Best") why = "routing is off or this is not config Best";
  else if (session.subtasksRun >= policy.maxSubtasks) why = `${session.subtasksRun} sub-tasks already ran; the limit is ${policy.maxSubtasks}`;
  else if (session.current.tier === "higher") why = "the main session is already on the higher model";
  else if (session.failedTargets.includes(modelKey(higher))) why = `${modelKey(higher)} is marked failing this session`;
  else if (suggestion.model.tier !== "higher" && floored.model.tier !== "higher") why = "the engine does not advise the higher model";
  else if (session.referenceSpendUsd + runUsd > policy.costCeilingUsd) why = "the sub-task would pass the task cost ceiling";

  const allowed = why === null;
  return {
    ruleId: allowed ? "subtask-escalate" : "no-subtask",
    action: allowed ? "subtask" : "stay",
    model: allowed ? higher : session.current,
    effort: "high",
    previous: session.current,
    engineId: engine.id,
    engineInput: engineInputFrom(session),
    engineOutput: suggestion,
    floorApplied: floored.applied,
    stay,
    switchTo: run.valid ? run : invalidEstimate(higher, "cold"),
    switchLosses: allowed ? ["main_session_history"] : [],
    reason: allowed
      ? `engine or floor asked for the higher model; sub-task starts from a ${tokens}-token spec (estimate: four characters a token)`
      : why!,
    cache: session.cache,
    compacted: session.compacted,
    prefixKnown: session.prefixKnown,
    keySlot: session.keySlot,
    actualUsd: 0,
    subtaskSpec: spec,
    error: null,
  };
}
