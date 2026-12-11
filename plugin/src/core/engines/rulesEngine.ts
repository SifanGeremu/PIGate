import type { Engine } from "./interface.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./models.ts";
import type { Session, Suggestion } from "../types.ts";

const HARD = [/security/i, /auth/i, /payment/i, /migrat/i, /concurr/i, /race/i];
const EASY = [/typo/i, /readme/i, /\bcomment\b/i, /\brename\b/i, /\bformat\b/i];

function blob(session: Session): string {
  return `${session.taskText}\n${session.paths.join("\n")}`;
}

/** No LLM. Keyword and failure heuristics only. */
export const rulesEngine: Engine = {
  id: "rules",
  suggest(session: Session): Suggestion {
    const failedHard =
      session.lastStatus === 413 ||
      session.lastStatus === 503 ||
      session.consecutiveFailures >= 2;
    if (failedHard || (session.toolFailed && session.current.tier === "lower")) {
      return {
        model: HIGHER_MODEL,
        effort: "high",
        confidence: 0.85,
        reason: "failure suggests the higher tier",
      };
    }
    if (session.toolFailed && session.current.tier === "higher") {
      return {
        model: HIGHER_MODEL,
        effort: "high",
        confidence: 0.7,
        reason: "tool failed on the higher tier; do not advise a drop",
      };
    }
    if (
      session.turnClass === "review" ||
      session.turnClass === "plan" ||
      HARD.some((re) => re.test(blob(session)))
    ) {
      return {
        model: HIGHER_MODEL,
        effort: "high",
        confidence: 0.8,
        reason: "hard keyword or review/plan turn",
      };
    }
    if (EASY.some((re) => re.test(blob(session))) && session.prefixTokens < 20_000) {
      return {
        model: LOWER_MODEL,
        effort: "low",
        confidence: 0.66,
        reason: "easy keyword and a short prefix",
      };
    }
    return {
      model: LOWER_MODEL,
      effort: "medium",
      confidence: 0.55,
      reason: "default lower tier",
    };
  },
};
