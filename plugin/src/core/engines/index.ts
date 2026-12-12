import type { Engine } from "./interface.ts";
import { heuristicEngine } from "./heuristicEngine.ts";
import { rulesEngine } from "./rulesEngine.ts";
import { tuningForceStepUpEngine } from "./tuningEngine.ts";

const ENGINES: Record<string, Engine> = {
  rules: rulesEngine,
  heuristic: heuristicEngine,
  "tuning-force-step-up": tuningForceStepUpEngine,
};

export function getEngine(id: string): Engine {
  const engine = ENGINES[id];
  if (!engine) throw new Error(`unknown engine: ${id}`);
  return engine;
}
