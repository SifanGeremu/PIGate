import type { Engine } from "./interface.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./models.ts";
import type { Effort, Session, Suggestion } from "../types.ts";

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Second engine, still no LLM. A score, not the rules engine's keyword list.
 * Swap it in with PIGATE_ENGINE=heuristic. Policy does not change.
 */
export const heuristicEngine: Engine = {
  id: "heuristic",
  suggest(session: Session): Suggestion {
    let score = 0.2;
    const paths = session.paths.join(" ");
    if (/auth|payment/i.test(paths)) score += 0.45;
    if (/security|migrat|concurr/i.test(session.taskText)) score += 0.25;
    if (session.turnClass === "review" || session.turnClass === "plan") score += 0.35;
    if (session.toolFailed && session.current.tier === "lower") score += 0.4;
    if (session.toolFailed && session.current.tier === "higher") score += 0.2;
    if (session.lastStatus === 413 || session.lastStatus === 503) score += 0.45;
    if (session.prefixTokens > 80_000) score += 0.1;
    if (session.turnIndex > 6) score += 0.05;
    if (/typo|readme|comment/i.test(session.taskText)) score -= 0.35;
    score = clamp(score, 0, 1);
    const effort: Effort = score >= 0.7 ? "high" : score >= 0.45 ? "medium" : "low";
    return {
      model: score >= 0.45 ? HIGHER_MODEL : LOWER_MODEL,
      effort,
      confidence: clamp(0.5 + Math.abs(score - 0.5), 0.5, 0.95),
      reason: `score ${score.toFixed(2)}`,
    };
  },
};
