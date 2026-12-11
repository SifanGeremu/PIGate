import type { Session, Suggestion } from "../types.ts";

/** Engines advise. They do not read policy and they do not price a switch. */
export interface Engine {
  id: string;
  suggest(session: Session): Suggestion;
}
