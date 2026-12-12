import type { Engine } from "./interface.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "./models.ts";
import type { Session, Suggestion } from "../types.ts";

/**
 * TUNING ONLY. Asks for the higher model as soon as the history has a tool call, so a smoke run
 * reaches the sub-task path on purpose. It still only advises: policy, floors, and the tool-history
 * guard decide. It refuses to run unless PIGATE_TUNING=1, and run-heldout.sh refuses that variable.
 */
export const tuningForceStepUpEngine: Engine = {
  id: "tuning-force-step-up",
  suggest(session: Session): Suggestion {
    if (process.env.PIGATE_TUNING !== "1") throw new Error("the tuning engine needs PIGATE_TUNING=1");
    if (session.toolCallsInHistory) {
      return { model: HIGHER_MODEL, effort: "high", confidence: 0.9, reason: "tuning: forced step up once a tool has been called" };
    }
    return { model: LOWER_MODEL, effort: "medium", confidence: 0.55, reason: "tuning: lower until the first tool call" };
  },
};
