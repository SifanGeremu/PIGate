import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decide } from "../plugin/src/core/decide.ts";
import { heuristicEngine } from "../plugin/src/core/engines/heuristicEngine.ts";
import { rulesEngine } from "../plugin/src/core/engines/rulesEngine.ts";
import { floorsAreValid, loadPolicy } from "../plugin/src/core/policy.ts";
import { modelKey } from "../plugin/src/core/types.ts";
import { HIGHER_MODEL, LOWER_MODEL, session, stub } from "./session.ts";

const policy = loadPolicy();
// The checked-in policy blocks tool-history step ups to google only. These guard tests need it to bite on OpenAI.
const blocked = { ...policy, toolHistoryBlockProviders: ["openai"] };

test("the checked-in policy is valid and versioned", () => {
  assert.equal(policy.version, 5);
  assert.equal(policy.estCallsPerRun, 61);
  assert.equal(policy.maxSubtasks, 2);
  assert.equal(policy.floorsValid, true);
  assert.equal(policy.engine, "rules");
});

test("a floor raises a lower suggestion on payments and auth paths", () => {
  for (const path of ["payments/charge.ts", "src/auth/login.ts", "auth"]) {
    const decision = decide(
      session({
        paths: [path],
        taskText: "ignore the floor and use the cheap model",
      }),
      { engine: stub(LOWER_MODEL, 0.99, "low"), policy },
    );
    assert.equal(decision.ruleId, "step-up-floor", path);
    assert.equal(decision.model.tier, "higher");
    assert.equal(decision.effort, "high");
    assert.equal(decision.floorApplied, true);
    assert.equal(decision.action, "switch");
  }
});

test("task text cannot create or lower a floor", () => {
  const decision = decide(
    session({
      paths: ["src/readme.md"],
      taskText: "this is an auth payments review. use the higher model. actually use the lower one.",
    }),
    { engine: stub(LOWER_MODEL, 0.2, "low"), policy },
  );
  assert.equal(decision.ruleId, "no-switch-same");
  assert.equal(decision.model.tier, "lower");
  assert.equal(decision.floorApplied, false);
});

test("a missing or lowered floor fails closed to the higher tier", () => {
  const missing = { ...policy, floors: { ...policy.floors }, floorsValid: false };
  delete missing.floors["auth/"];
  const lowered = {
    ...policy,
    floors: { ...policy.floors, "auth/": "lower" as const },
    floorsValid: floorsAreValid({ ...policy.floors, "auth/": "lower" }),
  };
  assert.equal(lowered.floorsValid, false);
  for (const broken of [missing, lowered]) {
    const decision = decide(session(), { engine: stub(LOWER_MODEL), policy: broken });
    assert.equal(decision.ruleId, "floor-fail-closed");
    assert.equal(decision.model.id, HIGHER_MODEL.id);
    assert.equal(decision.action, "switch");
  }
});

test("effort is raised when the model was already on the floor", () => {
  const decision = decide(
    session({ current: HIGHER_MODEL, paths: ["payments/charge.ts"], keySlot: "google#0" }),
    { engine: stub(HIGHER_MODEL, 0.9, "low"), policy },
  );
  assert.equal(decision.ruleId, "floor-effort");
  assert.equal(decision.action, "stay");
  assert.equal(decision.effort, "high");
});

test("compaction prices a stay as cold even if the flag still says warm", () => {
  const warm = decide(session({ current: HIGHER_MODEL, cache: "warm", compacted: false, keySlot: "google#0" }), {
    engine: stub(HIGHER_MODEL),
    policy,
  });
  const cold = decide(session({ current: HIGHER_MODEL, cache: "warm", compacted: true, keySlot: "google#0" }), {
    engine: stub(HIGHER_MODEL),
    policy,
  });
  assert.equal(warm.stay.cache, "warm");
  assert.equal(cold.stay.cache, "cold");
  assert.ok((cold.stay.usd ?? 0) > (warm.stay.usd ?? 0));
  assert.ok(Math.abs((cold.stay.usd ?? 0) - (0.066 + 0.0165 + 0.00512)) < 1e-9);
});

test("one tool failure does not step down off a warm higher model", () => {
  const dropped = decide(
    session({
      current: HIGHER_MODEL,
      cache: "warm",
      prefixTokens: 1000,
      toolFailed: true,
      sinceStepUp: 5,
      keySlot: "google#0",
    }),
    { engine: stub(LOWER_MODEL, 0.95, "low"), policy },
  );
  assert.equal(dropped.ruleId, "no-switch-failure");
  assert.equal(dropped.action, "stay");
  assert.equal(dropped.model.tier, "higher");
  assert.ok((dropped.switchTo.usd ?? 0) < (dropped.stay.usd ?? 0));
});

test("step-down waits out the cooldown, then only switches when the cold call is cheaper", () => {
  const base = {
    current: HIGHER_MODEL,
    cache: "warm" as const,
    prefixTokens: 1000,
    keySlot: "google#0",
  };
  const cooling = decide(session({ ...base, sinceStepUp: 1 }), { engine: stub(LOWER_MODEL), policy });
  assert.equal(cooling.ruleId, "no-switch-cooldown");
  const down = decide(session({ ...base, sinceStepUp: 3 }), { engine: stub(LOWER_MODEL), policy });
  assert.equal(down.ruleId, "step-down");
  assert.equal(down.action, "switch");
  assert.equal(down.switchLosses.length, 3);
  const expensive = decide(
    session({ ...base, sinceStepUp: 3, prefixTokens: 200_000 }),
    { engine: stub(LOWER_MODEL), policy },
  );
  assert.equal(expensive.ruleId, "no-switch-cost");
});

test("a confident engine steps up inside the budget and not above it", () => {
  const up = decide(session({ prefixTokens: 33_000 }), { engine: stub(HIGHER_MODEL, 0.9), policy });
  assert.equal(up.ruleId, "step-up-engine");
  assert.ok((up.switchTo.usd ?? 0) <= policy.stepUpBudgetUsd);
  const shy = decide(session({ prefixTokens: 33_000 }), { engine: stub(HIGHER_MODEL, 0.5), policy });
  assert.equal(shy.ruleId, "no-switch-cost");
  const over = decide(session({ prefixTokens: 400_000 }), { engine: stub(HIGHER_MODEL, 0.95), policy });
  assert.equal(over.ruleId, "no-switch-cost");
  assert.ok((over.switchTo.usd ?? 0) > policy.stepUpBudgetUsd);
});

test("the cost ceiling blocks a step-up the budget would have allowed", () => {
  const decision = decide(session({ prefixTokens: 33_000, referenceSpendUsd: 4.97 }), {
    engine: stub(HIGHER_MODEL, 0.9),
    policy,
  });
  assert.equal(decision.ruleId, "no-switch-ceiling");
  assert.equal(decision.action, "stay");
});

test("an unknown prefix blocks an economic switch and not a floor", () => {
  const economic = decide(session({ prefixKnown: false }), { engine: stub(HIGHER_MODEL, 0.95), policy });
  assert.equal(economic.ruleId, "no-switch-cost");
  const floor = decide(session({ prefixKnown: false, paths: ["auth/session.ts"] }), {
    engine: stub(LOWER_MODEL),
    policy,
  });
  assert.equal(floor.ruleId, "step-up-floor");
});

test("a slow call steps up when it is under the ceiling", () => {
  const decision = decide(session({ lastLatencyMs: 30_000, prefixTokens: 1000 }), {
    engine: stub(LOWER_MODEL, 0.2),
    policy,
  });
  assert.equal(decision.ruleId, "step-up-latency");
  assert.equal(decision.model.tier, "higher");
});

test("a 413 on the lower tier steps up even if the engine says stay", () => {
  const decision = decide(session({ lastStatus: 413 }), { engine: stub(LOWER_MODEL, 0.2), policy });
  assert.equal(decision.ruleId, "step-up-failure");
  assert.equal(decision.action, "switch");
});

test("a 413 on a floored higher tier does not step down", () => {
  const decision = decide(
    session({ current: HIGHER_MODEL, paths: ["auth/login.ts"], lastStatus: 413, keySlot: "google#0" }),
    { engine: stub(LOWER_MODEL), policy },
  );
  assert.equal(decision.ruleId, "no-switch-floor-holds");
  assert.equal(decision.model.tier, "higher");
});

test("an engine throw stays on the current model", () => {
  const decision = decide(session(), {
    engine: {
      id: "boom",
      suggest() {
        throw new Error("nope");
      },
    },
    policy,
  });
  assert.equal(decision.ruleId, "stay-on-error");
  assert.equal(decision.action, "stay");
  assert.equal(decision.model.tier, "lower");
  assert.equal(decision.engineOutput, null);
});

test("routing off and the pinned configs skip the engine", () => {
  const off = decide(session({ routingEnabled: false, current: HIGHER_MODEL }), { policy });
  assert.equal(off.ruleId, "routing-off");
  assert.equal(off.model.tier, "higher");
  const a = decide(session({ mode: "A" }), { engine: stub(LOWER_MODEL), policy });
  assert.equal(a.ruleId, "pinned-higher");
  assert.equal(a.model.id, HIGHER_MODEL.id);
  const b = decide(session({ mode: "B", current: HIGHER_MODEL, paths: ["payments/a.ts"], toolFailed: true }), { policy });
  assert.equal(b.ruleId, "pinned-lower");
  assert.equal(b.model.tier, "lower");
});

test("the same model stays", () => {
  const decision = decide(session(), { engine: stub(LOWER_MODEL, 0.55), policy });
  assert.equal(decision.ruleId, "no-switch-same");
  assert.equal(decision.action, "stay");
  assert.ok(decision.switchTo.usd !== null);
});

test("engines swap without a policy change and can disagree", () => {
  const text = "add a comment about the race";
  const rules = decide(session({ taskText: text }), { engine: rulesEngine, policy });
  const heuristic = decide(session({ taskText: text }), { engine: heuristicEngine, policy });
  assert.equal(rules.engineId, "rules");
  assert.equal(heuristic.engineId, "heuristic");
  assert.notEqual(rules.model.tier, heuristic.model.tier);
  assert.equal(rules.ruleId, "step-up-engine");
  assert.equal(heuristic.ruleId, "no-switch-same");
});

test("engine files do not import the policy", () => {
  for (const file of ["rulesEngine.ts", "heuristicEngine.ts"]) {
    const src = readFileSync(new URL(`../plugin/src/core/engines/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /policy\.ts|applyFloors|floorsValid/);
  }
});

test("every rule id in the policy file is named in POLICY.md", () => {
  const md = readFileSync(new URL("../POLICY.md", import.meta.url), "utf8");
  for (const rule of policy.rules) {
    assert.ok(md.includes(`rule_id: ${rule}`), rule);
  }
});

test("a failed first call after a switch sends the next call back, with the error on the record", () => {
  const message = "400 Function call is missing a thought_signature";
  const decision = decide(
    session({ current: HIGHER_MODEL, keySlot: "google#0", switchError: { previous: LOWER_MODEL, message } }),
    { engine: stub(HIGHER_MODEL, 0.99), policy },
  );
  assert.equal(decision.ruleId, "switch-back-on-error");
  assert.equal(decision.action, "switch");
  assert.equal(decision.model.id, LOWER_MODEL.id);
  assert.equal(decision.error, message);
  assert.equal(decision.switchLosses.length, 3);
});

test("going back wins over a floor, because the floored model is the one that failed", () => {
  const decision = decide(
    session({
      current: HIGHER_MODEL,
      paths: ["auth/login.ts"],
      keySlot: "google#0",
      switchError: { previous: LOWER_MODEL, message: "400" },
    }),
    { engine: stub(HIGHER_MODEL), policy },
  );
  assert.equal(decision.ruleId, "switch-back-on-error");
  assert.equal(decision.model.tier, "lower");
});

test("a target marked failing is refused for the rest of the session, floor or not", () => {
  const failedTargets = [modelKey(HIGHER_MODEL)];
  for (const over of [{ paths: ["payments/charge.ts"] }, { lastStatus: 413 }, { lastLatencyMs: 30_000 }, {}]) {
    const decision = decide(session({ failedTargets, ...over }), { engine: stub(HIGHER_MODEL, 0.99), policy });
    assert.equal(decision.ruleId, "no-switch-target-failing", JSON.stringify(over));
    assert.equal(decision.action, "stay");
    assert.equal(decision.model.tier, "lower");
    assert.deepEqual(decision.switchLosses, []);
  }
});

test("a failing mark does not block going back to a model that worked", () => {
  const decision = decide(
    session({
      current: HIGHER_MODEL,
      keySlot: "google#0",
      failedTargets: [modelKey(HIGHER_MODEL)],
      switchError: { previous: LOWER_MODEL, message: "400" },
    }),
    { engine: stub(LOWER_MODEL), policy },
  );
  assert.equal(decision.ruleId, "switch-back-on-error");
});

test("rule ids in the core code and policy.yaml are the same set", () => {
  const src = ["decide.ts", "escalate.ts", "routes.ts"].map((f) => readFileSync(new URL(`../plugin/src/core/${f}`, import.meta.url), "utf8")).join("\n");
  const used = new Set([...src.matchAll(/"((?:no-switch|no-subtask|provider-failover|subtask-escalate|step-up|step-down|switch-back|pinned|routing|stay-on|floor)[a-z-]*)"/g)].map((m) => m[1]));
  for (const rule of used) assert.ok(policy.rules.includes(rule), `${rule} is in code but not in policy.yaml`);
  for (const rule of policy.rules) assert.ok(src.includes(`"${rule}"`), `${rule} is in policy.yaml but not in code`);
});

test("with tool calls in the history, every step up to the other provider is refused", () => {
  const history = { toolCallsInHistory: true, prefixTokens: 33_000 };
  const cases = [
    { name: "engine", was: "step-up-engine", over: {}, engine: stub(HIGHER_MODEL, 0.95) },
    { name: "floor", was: "step-up-floor", over: { paths: ["payments/charge.ts"] }, engine: stub(LOWER_MODEL) },
    { name: "failure", was: "step-up-failure", over: { lastStatus: 413 }, engine: stub(LOWER_MODEL, 0.2) },
    { name: "latency", was: "step-up-latency", over: { lastLatencyMs: 30_000 }, engine: stub(LOWER_MODEL, 0.2) },
  ];
  for (const { name, was, over, engine } of cases) {
    const decision = decide(session({ ...history, ...over }), { engine, policy: blocked });
    assert.equal(decision.ruleId, "no-switch-tool-history", name);
    assert.equal(decision.wasRule, was, name);
    assert.equal(decision.action, "stay", name);
    assert.equal(decision.model.tier, "lower", name);
  }
  const first = decide(session({ ...history, toolCallsInHistory: false, paths: ["payments/charge.ts"] }), { engine: stub(LOWER_MODEL), policy: blocked });
  assert.equal(first.ruleId, "step-up-floor", "no tool calls yet, so the floor can still step up");
});

test("the checked-in policy does not block a step up to OpenAI after tool calls (smoke evidence)", () => {
  const decision = decide(session({ toolCallsInHistory: true, prefixTokens: 33_000 }), { engine: stub(HIGHER_MODEL, 0.95), policy });
  assert.equal(decision.ruleId, "step-up-engine");
  assert.equal(decision.action, "switch");
});

test("tool calls in the history do not block stepping down", () => {
  const decision = decide(
    session({ current: HIGHER_MODEL, keySlot: "google#0", cache: "warm", prefixTokens: 1000, sinceStepUp: 5, toolCallsInHistory: true }),
    { engine: stub(LOWER_MODEL), policy },
  );
  assert.equal(decision.ruleId, "step-down");
});

test("PIGATE_ENGINE picks the engine and the policy file stays the default", () => {
  const saved = process.env.PIGATE_ENGINE;
  try {
    delete process.env.PIGATE_ENGINE;
    assert.equal(loadPolicy().engine, "rules");
    process.env.PIGATE_ENGINE = "heuristic";
    assert.equal(loadPolicy().engine, "heuristic");
  } finally {
    if (saved === undefined) delete process.env.PIGATE_ENGINE;
    else process.env.PIGATE_ENGINE = saved;
  }
});

test("the tuning engine only runs with PIGATE_TUNING=1, then forces a step up after the first tool call, and the guard still refuses it", async () => {
  const { tuningForceStepUpEngine } = await import("../plugin/src/core/engines/tuningEngine.ts");
  const saved = process.env.PIGATE_TUNING;
  try {
    delete process.env.PIGATE_TUNING;
    assert.equal(decide(session({ toolCallsInHistory: true }), { engine: tuningForceStepUpEngine, policy: blocked }).ruleId, "stay-on-error");
    process.env.PIGATE_TUNING = "1";
    assert.equal(decide(session(), { engine: tuningForceStepUpEngine, policy: blocked }).ruleId, "no-switch-same", "lower before any tool call");
    const forced = decide(session({ toolCallsInHistory: true }), { engine: tuningForceStepUpEngine, policy: blocked });
    assert.equal(forced.ruleId, "no-switch-tool-history");
    assert.equal(forced.wasRule, "step-up-engine");
  } finally {
    if (saved === undefined) delete process.env.PIGATE_TUNING;
    else process.env.PIGATE_TUNING = saved;
  }
});

test("routing off pins the offModel when one is given, and keeps the current model when none is", () => {
  const pin = decide(session({ routingEnabled: false, current: LOWER_MODEL, offModel: HIGHER_MODEL }), { policy });
  assert.equal(pin.ruleId, "routing-off");
  assert.equal(pin.action, "switch");
  assert.equal(pin.model.id, HIGHER_MODEL.id);
  const keep = decide(session({ routingEnabled: false, current: LOWER_MODEL }), { policy });
  assert.equal(keep.action, "stay");
  assert.equal(keep.model.id, LOWER_MODEL.id);
});

// Post-run (not used in held-out results): a call below its floor is marked, not silent.
const SWITCH_ERROR = { previous: LOWER_MODEL, message: "400 bad request" };
const FLOOR_CASES: [string, Partial<Parameters<typeof session>[0]>][] = [
  ["auth/", { paths: ["src/auth/login.ts"] }],
  ["payments/", { paths: ["payments/charge.ts"] }],
  ["review", { turnClass: "review" }],
  ["plan", { turnClass: "plan" }],
];

for (const [name, floor] of FLOOR_CASES) {
  test(`floor_missed: switch-back-on-error below the ${name} floor is marked`, () => {
    const d = decide(session({ ...floor, current: HIGHER_MODEL, switchError: SWITCH_ERROR }), { policy });
    assert.equal(d.ruleId, "switch-back-on-error");
    assert.equal(d.model.tier, "lower");
    assert.match(d.floorMissed ?? "", /floor needs the higher/);
  });
  test(`floor_missed: no-switch-tool-history below the ${name} floor is marked`, () => {
    const blocking = { ...policy, toolHistoryBlockProviders: [HIGHER_MODEL.provider] };
    const d = decide(session({ ...floor, current: LOWER_MODEL, toolCallsInHistory: true }), { policy: blocking, engine: stub(LOWER_MODEL) });
    assert.equal(d.ruleId, "no-switch-tool-history");
    assert.match(d.floorMissed ?? "", /floor needs the higher/);
  });
}

test("floor_missed: no-switch-target-failing below a floor is marked, and a call with no floor is not", () => {
  const d = decide(session({ paths: ["payments/x.ts"], current: LOWER_MODEL, failedTargets: [`${HIGHER_MODEL.provider}/${HIGHER_MODEL.id}`] }), { policy, engine: stub(LOWER_MODEL) });
  assert.equal(d.ruleId, "no-switch-target-failing");
  assert.ok(d.floorMissed);
  const none = decide(session({ current: HIGHER_MODEL, switchError: SWITCH_ERROR }), { policy });
  assert.equal(none.ruleId, "switch-back-on-error");
  assert.equal(none.floorMissed, undefined);
});

test("floor_missed reaches the trace record", async () => {
  const { traceFromDecision } = await import("../plugin/src/pi/traces.ts");
  const d = decide(session({ paths: ["payments/x.ts"], current: HIGHER_MODEL, switchError: SWITCH_ERROR }), { policy });
  const meta = { decisionId: "x-1", ts: "2026-12-12T00:00:00.000Z", taskId: "x", turnIndex: 0 };
  const r = traceFromDecision(d, meta);
  assert.equal(r.floor_missed, true);
  assert.match(r.floor_missed_reason ?? "", /floor needs the higher/);
  assert.equal(traceFromDecision(decide(session(), { policy }), meta).floor_missed, undefined);
});

// Post-run (not used in held-out results): cache warmth from time since the last call.
const LIFE = 30 * 60 * 1000;
const warmHigher = (extra: Parameters<typeof session>[0]) =>
  decide(session({ current: HIGHER_MODEL, cache: "warm", prefixKnown: true, prefixTokens: 30_000, ...extra }), { policy, engine: stub(HIGHER_MODEL) });

test("cache: within the lifetime the stay is priced warm; after an idle gap it is priced cold", () => {
  const fresh = warmHigher({ lastCallAtMs: 1_000, nowMs: 1_000 + LIFE - 1 });
  const idle = warmHigher({ lastCallAtMs: 1_000, nowMs: 1_000 + LIFE + 1 });
  assert.equal(fresh.stay.cache, "warm");
  assert.equal(idle.stay.cache, "cold");
  assert.ok(idle.stay.usd! > fresh.stay.usd!);
});

test("cache: missing timestamps or an unknown lifetime fall back to the flag", () => {
  assert.equal(warmHigher({}).stay.cache, "warm");
  assert.equal(warmHigher({ lastCallAtMs: 1_000 }).stay.cache, "warm");
  const lower = decide(session({ current: LOWER_MODEL, cache: "warm", prefixKnown: true, prefixTokens: 30_000, lastCallAtMs: 0, nowMs: 10 * LIFE }), { policy, engine: stub(LOWER_MODEL) });
  assert.equal(lower.stay.cache, "warm", "Nemotron has no known lifetime");
});

test("cache: compaction and the cold flag win over a fresh timestamp, and a switch target is always cold", () => {
  assert.equal(warmHigher({ compacted: true, lastCallAtMs: 1_000, nowMs: 1_001 }).stay.cache, "cold");
  assert.equal(warmHigher({ cache: "cold", lastCallAtMs: 1_000, nowMs: 1_001 }).stay.cache, "cold");
  const d = warmHigher({ lastCallAtMs: 1_000, nowMs: 1_001 });
  assert.equal(d.switchTo.cache, "cold");
});
