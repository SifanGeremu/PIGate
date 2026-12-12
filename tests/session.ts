import { HIGHER_MODEL, LOWER_MODEL } from "../plugin/src/core/engines/models.ts";
import type { Engine } from "../plugin/src/core/engines/interface.ts";
import type { Effort, ModelRef, Session } from "../plugin/src/core/types.ts";

export function session(over: Partial<Session> = {}): Session {
  return {
    turnIndex: 1,
    mode: "Best",
    routingEnabled: true,
    current: LOWER_MODEL,
    cache: "warm",
    compacted: false,
    prefixKnown: true,
    prefixTokens: 33_000,
    deltaTokens: 0,
    paths: [],
    taskText: "fix the loop",
    turnClass: "code",
    lastStatus: null,
    lastLatencyMs: null,
    consecutiveFailures: 0,
    toolFailed: false,
    sinceStepUp: 3,
    referenceSpendUsd: 0,
    keySlot: "openrouter#0",
    failedTargets: [],
    switchError: null,
    toolCallsInHistory: false,
    subtasksRun: 0,
    ...over,
  };
}

export function stub(model: ModelRef, confidence = 0.9, effort: Effort = "medium"): Engine {
  return {
    id: "stub",
    suggest() {
      return { model, effort, confidence, reason: "stub" };
    },
  };
}

export { HIGHER_MODEL, LOWER_MODEL };
