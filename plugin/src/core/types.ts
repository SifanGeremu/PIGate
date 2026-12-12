export type Tier = "lower" | "higher";
export type Effort = "low" | "medium" | "high";
export type CacheState = "warm" | "cold";
export type RouteMode = "A" | "B" | "Best";
export type TurnClass = "review" | "plan" | "code";

export interface ModelRef {
  provider: string;
  id: string;
  tier: Tier;
}

export interface Session {
  turnIndex: number;
  mode: RouteMode;
  routingEnabled: boolean;
  /** Model that routing-off pins. Unset means keep the current model (internal safe path). */
  offModel?: ModelRef;
  current: ModelRef;
  /** Stale if `compacted` is true. decide() forces cold in that case. */
  cache: CacheState;
  compacted: boolean;
  /** Post-run: epoch ms of the last successful call and of this decision. With the provider's cache lifetime they replace the flag; if either is missing the flag is used. */
  lastCallAtMs?: number | null;
  nowMs?: number;
  /** False when Pi did not report a context size. Economics then refuse to switch. */
  prefixKnown: boolean;
  prefixTokens: number;
  deltaTokens: number;
  paths: string[];
  /** Engine advice may read this. Floors must not. */
  taskText: string;
  turnClass: TurnClass;
  lastStatus: number | null;
  lastLatencyMs: number | null;
  consecutiveFailures: number;
  /** A failed tool or test on this task. Never a reason to step down. */
  toolFailed: boolean;
  /** Turns since the last step up to higher. 0 means it just happened. */
  sinceStepUp: number;
  referenceSpendUsd: number;
  keySlot: string;
  /** Models (`provider/id`) that failed on their first call after a switch. Never a switch target again this session. */
  failedTargets: string[];
  /** Set for one turn after the first call following a switch returned a provider error. */
  switchError: { previous: ModelRef; message: string } | null;
  /** Any tool call or tool result in the main-session history. */
  toolCallsInHistory: boolean;
  /** Sub-tasks already started in this session. */
  subtasksRun: number;
}

export interface Suggestion {
  model: ModelRef;
  effort: Effort;
  confidence: number;
  reason: string;
}

export interface CostEstimate {
  valid: boolean;
  model: ModelRef;
  cache: CacheState;
  prefixTokens: number;
  deltaTokens: number;
  outputTokens: number;
  prefixUsd: number | null;
  deltaUsd: number | null;
  outputUsd: number | null;
  cacheWritePremiumUsd: number | null;
  usd: number | null;
}

export interface Decision {
  ruleId: string;
  /** subtask: the main session stays put and a fresh-context run on another model does the work.
   *  failover: the same model through its other route. Not a switch. */
  action: "stay" | "switch" | "subtask" | "failover";
  model: ModelRef;
  effort: Effort;
  previous: ModelRef;
  engineId: string;
  engineInput: EngineInput;
  engineOutput: Suggestion | null;
  floorApplied: boolean;
  stay: CostEstimate;
  switchTo: CostEstimate;
  switchLosses: string[];
  reason: string;
  cache: CacheState;
  compacted: boolean;
  prefixKnown: boolean;
  keySlot: string;
  actualUsd: 0;
  subtaskSpec: string | null;
  /** The provider error that caused this decision, when one did. */
  error: string | null;
  /** When a guard turned a switch into a stay, the rule that had asked for the switch. */
  wasRule?: string;
  /** Post-run (not used in held-out results): set when this decision leaves a floor call on the lower model. Says why. */
  floorMissed?: string;
}

/** What an engine is allowed to see. No floors, no prices, no rule ids. */
export interface EngineInput {
  turnIndex: number;
  current: ModelRef;
  cache: CacheState;
  compacted: boolean;
  prefixTokens: number;
  paths: string[];
  taskTextExcerpt: string;
  taskTextChars: number;
  turnClass: TurnClass;
  lastStatus: number | null;
  toolFailed: boolean;
  consecutiveFailures: number;
}

export const SWITCH_LOSSES = [
  "prompt_cache",
  "thinking_blocks",
  "provider_session_affinity",
] as const;

export const TASK_TEXT_EXCERPT = 2000;

export function modelKey(model: ModelRef): string {
  return `${model.provider}/${model.id}`;
}

export function sameModel(a: ModelRef, b: ModelRef): boolean {
  return a.provider === b.provider && a.id === b.id;
}

export function engineInputFrom(session: Session): EngineInput {
  return {
    turnIndex: session.turnIndex,
    current: session.current,
    cache: session.cache,
    compacted: session.compacted,
    prefixTokens: session.prefixTokens,
    paths: session.paths,
    taskTextExcerpt: session.taskText.slice(0, TASK_TEXT_EXCERPT),
    taskTextChars: session.taskText.length,
    turnClass: session.turnClass,
    lastStatus: session.lastStatus,
    toolFailed: session.toolFailed,
    consecutiveFailures: session.consecutiveFailures,
  };
}
