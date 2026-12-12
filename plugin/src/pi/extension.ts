import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { decide } from "../core/decide.ts";
import { decideEscalation } from "../core/escalate.ts";
import { priceFor } from "../core/cost.ts";
import { modelKey, type ModelRef, type RouteMode, type Session } from "../core/types.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "../core/engines/models.ts";
import { loadPolicy } from "../core/policy.ts";
import { makePacer } from "../core/pace.ts";
import { FAILOVER_RULE, ROUTES, freeRemainingFrom, otherRoute, routeOfModel, startRoute, type Route } from "../core/routes.ts";
import { EMPTY_ERROR_STATE, nextErrorAction, type ErrorState } from "../keys/errors.ts";
import { applyCurrentKey, loadPool, providerForModel, rotate } from "../keys/pool.ts";
import { actualUsd, referenceUsd } from "../prices.ts";
import { runSubtask } from "./escalate.ts";
import { buildHandoffSpec } from "./handoff.ts";
import { buildReceipt, formatReceipt } from "./receipt.ts";
import { lastErrorEntryId, pathsIn, toolCallsIn, turnClassIn, userTextFromEntries } from "./snapshot.ts";
import { applySubtaskSpec, findSubtaskSpec } from "./subtask.ts";
import { compactionMarks, rebindAfterKeyRotation, toolFailedFromEvent } from "./signals.ts";
import { traceFromDecision, usageFromUnknown, writeTraces, type TraceRecord } from "./traces.ts";

interface PiApi {
  on(event: string, handler: (event: unknown, ctx: Ctx) => unknown): void;
  registerCommand(name: string, options: { description: string; handler: (args: string, ctx: Ctx) => Promise<void> | void }): void;
  setModel(model: unknown): Promise<boolean>;
  setThinkingLevel(level: string): void;
  appendUsage?(record: unknown): void;
}

interface Ctx {
  cwd?: string;
  signal?: AbortSignal;
  model?: { provider?: string; id?: string } | null;
  modelRegistry?: { find?: (provider: string, id: string) => unknown };
  ui?: { notify?: (message: string, level?: string) => void };
  sessionManager?: { getEntries?: () => unknown[] };
  getContextUsage?: () => { tokens?: number } | null;
}

/** Step-up rules whose refusal starts a sub-task. Latency and provider failure are not here: a sub-task does not fix the main session's provider. */
const AUTO_SUBTASK_RULES = ["step-up-floor", "step-up-engine"];

/**
 * Thin Pi adapter. Routing runs at turn_start via setModel, which is before
 * Pi binds the provider client. before_provider_request does not change the
 * model. The only payload edit is a SUBTASK: spec. A sub-task result is added
 * as one new message at the end of a turn, and nothing earlier is rewritten.
 */
export default function pigate(pi: PiApi) {
  const pool = loadPool();
  let routingEnabled = process.env.PIGATE_OFF !== "1";
  let cache: "warm" | "cold" = "cold";
  let lastCallAtMs: number | null = null; // post-run: time of the last successful call, for the cache lifetime check
  let compacted = false;
  let toolFailed = false;
  let sinceStepUp = 3;
  let lastStatus: number | null = null;
  let lastLatencyMs: number | null = null;
  let callStarted = 0;
  let referenceSpendUsd = 0;
  let errorState: ErrorState = { ...EMPTY_ERROR_STATE };
  let note = "";
  let records: TraceRecord[] = [];
  let openId: string | null = null;
  let seenCompactions = 0;
  let rebindKey = false;
  let failedTargets: string[] = [];
  let pendingFallback: { previous: ModelRef; message: string } | null = null;
  let fallbackKicked = false;
  let wantSubtask = false;
  let subtasksRun = 0;
  let route: Route = "openrouter"; // which API serves Nemotron right now
  let failedRoutes: Route[] = [];
  // Nemotron routes only (B and Best). Same spacing for both configs. The wait is left out of latency.
  const paceNemotron = makePacer(Number(process.env.PIGATE_NEMOTRON_RPM || 0));
  let waitedMs = 0;
  const taskId = process.env.PIGATE_TASK_ID || "local";
  const preflight = process.env.PIGATE_ROUTE_PREFLIGHT !== "off"; // tests only
  const piCommand = process.env.PIGATE_PI_COMMAND || undefined; // tests only: a fake Pi for the sub-task
  const tracePath = join(process.env.PIGATE_TRACE_DIR || "traces", `${taskId}.jsonl`);

  const rawMode = process.env.PIGATE_MODE ?? "Best"; // read once: the config does not change inside a run
  const configured: RouteMode = rawMode === "A" || rawMode === "B" || rawMode === "Best" ? rawMode : "Best";
  function mode(): RouteMode {
    return configured;
  }

  function currentModel(ctx: Ctx): ModelRef {
    const provider = ctx.model?.provider;
    const id = ctx.model?.id;
    if (routeOfModel(ctx.model)) return LOWER_MODEL; // either route is the same logical model
    if (provider === HIGHER_MODEL.provider && id === HIGHER_MODEL.id) return HIGHER_MODEL;
    if (provider === LOWER_MODEL.provider && id === LOWER_MODEL.id) return LOWER_MODEL;
    if (provider && id) return { provider, id, tier: provider === "google" || provider === "openai" ? "higher" : "lower" };
    return mode() === "A" ? HIGHER_MODEL : LOWER_MODEL;
  }

  function say(ctx: Ctx, message: string) {
    ctx.ui?.notify?.(message, "info");
    console.log(message);
  }

  pi.on("session_start", async (_event, ctx) => {
    cache = "cold";
    lastCallAtMs = null;
    compacted = false;
    toolFailed = false;
    sinceStepUp = 3;
    lastStatus = null;
    lastLatencyMs = null;
    referenceSpendUsd = 0;
    errorState = { ...EMPTY_ERROR_STATE };
    records = [];
    openId = null;
    seenCompactions = 0;
    rebindKey = false;
    failedTargets = [];
    pendingFallback = null;
    fallbackKicked = false;
    wantSubtask = false;
    subtasksRun = 0;
    route = routeOfModel(ctx.model) ?? "openrouter";
    failedRoutes = [];
    if (mode() === "A" || !preflight) return;
    // Start on the route that can cover a run. OpenRouter says how many free requests are left today; NVIDIA does not.
    const remaining = await openrouterFreeRemaining();
    const start = startRoute(remaining, loadPolicy().estCallsPerRun);
    if (start !== route) {
      const from = route;
      route = start;
      logFailover(ctx, from, start, null, `OpenRouter reports ${remaining} free requests left today, fewer than the ${loadPolicy().estCallsPerRun} an estimated run needs (estimate from smoke 2); starting on NVIDIA`);
    }
  });

  async function openrouterFreeRemaining(): Promise<number | null> {
    const key = (process.env.OPENROUTER_API_KEYS || process.env.OPENROUTER_API_KEY || "").split(",")[0].trim();
    if (!key) return null;
    try {
      const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
      return res.ok ? freeRemainingFrom(await res.json()) : null;
    } catch {
      return null;
    }
  }

  /** A route change is logged as its own record, action "failover". It is not a switch and not a model call. */
  function logFailover(ctx: Ctx, from: Route, to: Route, status: number | null, reason: string) {
    const session = snapshot(ctx, records.length);
    const base = decide({ ...session, routingEnabled: false, offModel: undefined });
    const decision = {
      ...base,
      ruleId: FAILOVER_RULE,
      action: "failover" as const,
      model: LOWER_MODEL,
      reason: `${from} -> ${to}: ${reason}`,
      error: status === null ? null : `HTTP ${status}`,
      switchLosses: ["prompt_cache", "thinking_blocks"],
    };
    records.push(
      traceFromDecision(decision, { decisionId: `${taskId}-${records.length + 1}`, ts: new Date().toISOString(), taskId, turnIndex: session.turnIndex, route: to }),
    );
    writeTraces(tracePath, records);
    cache = "cold";
    console.log(`provider failover ${from} -> ${to} ${reason}`);
  }

  function markCompacted() {
    compacted = true;
    cache = "cold";
  }

  pi.on("session_before_compact", markCompacted);
  pi.on("session_compact", markCompacted);

  function snapshot(ctx: Ctx, turnIndex: number): Session {
    const entries = ctx.sessionManager?.getEntries?.() ?? [];
    const marks = compactionMarks(entries);
    if (marks > seenCompactions) {
      markCompacted();
      seenCompactions = marks;
    }
    const taskText = userTextFromEntries(entries);
    const usage = ctx.getContextUsage?.();
    const prefixKnown = typeof usage?.tokens === "number";
    const current = currentModel(ctx);
    const provider = providerForModel(ctx.model?.provider ?? current.provider);
    const keySlot = provider ? applyCurrentKey(pool, provider) : `${current.provider}#none`;
    return {
      turnIndex,
      mode: mode(),
      routingEnabled,
      offModel: routingEnabled ? undefined : mode() === "B" ? LOWER_MODEL : HIGHER_MODEL, // off pins A's model for Best and A, B's for B
      current,
      cache,
      compacted,
      lastCallAtMs,
      nowMs: Date.now(),
      prefixKnown,
      prefixTokens: prefixKnown ? usage!.tokens! : 0,
      deltaTokens: 0,
      paths: pathsIn(taskText),
      taskText,
      turnClass: turnClassIn(taskText),
      lastStatus,
      lastLatencyMs,
      consecutiveFailures: lastStatus ? 1 : 0,
      toolFailed,
      sinceStepUp,
      referenceSpendUsd,
      keySlot,
      failedTargets,
      switchError: pendingFallback,
      toolCallsInHistory: toolCallsIn(entries),
      subtasksRun,
    };
  }

  pi.on("turn_start", async (_event, ctx) => {
    const event = _event as { turnIndex?: number };
    const entries = ctx.sessionManager?.getEntries?.() ?? [];
    const taskText = userTextFromEntries(entries);
    const session = snapshot(ctx, event.turnIndex ?? records.length);
    const current = session.current;
    pendingFallback = null;
    fallbackKicked = false;
    let decision;
    try {
      decision = decide(session);
    } catch (error) {
      decision = decide({ ...session, routingEnabled: false, offModel: undefined });
      decision = { ...decision, ruleId: "stay-on-error", reason: `decide threw: ${(error as Error).message}`, action: "stay", model: current };
    }
    // A step up the main session may not take is handed to a sub-task at the end of this turn.
    wantSubtask = decision.ruleId === "no-switch-tool-history" && AUTO_SUBTASK_RULES.includes(decision.wasRule ?? "");
    if (note) decision = { ...decision, reason: `${decision.reason} (${note})` };
    note = "";
    const spec = findSubtaskSpec(taskText);
    if (spec) decision = { ...decision, subtaskSpec: spec };

    // The logical model decides; `route` says which API reaches it when it is Nemotron.
    const want = decision.model.tier === "lower" ? ROUTES[route] : decision.model;
    const actualRoute = routeOfModel(ctx.model);
    const routeMoved = decision.model.tier === "lower" && actualRoute !== null && actualRoute !== route;
    if (decision.action === "switch") {
      const target = providerForModel(want.provider);
      if (target) decision = { ...decision, keySlot: applyCurrentKey(pool, target) };
      const found = ctx.modelRegistry?.find?.(want.provider, want.id);
      const ok = found ? await pi.setModel(found) : false;
      if (ok) rebindKey = false;
      if (!ok) {
        decision = {
          ...decision,
          action: "stay",
          model: current,
          ruleId: "stay-on-error",
          switchLosses: [],
          reason: `setModel failed for ${want.provider}/${want.id}; staying`,
        };
      }
    } else if (rebindKey || routeMoved) {
      const found = ctx.modelRegistry?.find?.(want.provider, want.id);
      const ok = found ? await pi.setModel(found) : false;
      if (ok) rebindKey = false;
      else {
        if (routeMoved && actualRoute) route = actualRoute; // could not move; stay where Pi is
        decision = { ...decision, reason: `${decision.reason} (${routeMoved ? "route" : "key"} rebind failed)` };
      }
    }
    try {
      pi.setThinkingLevel(decision.effort);
    } catch {
      // Effort is advice. A model that rejects the level is not a routing failure.
    }
    if (decision.action === "switch" && decision.model.tier === "higher") sinceStepUp = 0;
    else sinceStepUp += 1;

    const record = traceFromDecision(decision, {
      decisionId: `${taskId}-${records.length + 1}`,
      ts: new Date().toISOString(),
      taskId,
      turnIndex: session.turnIndex,
      route: decision.model.tier === "lower" ? route : decision.model.provider,
    });
    records.push(record);
    openId = record.decision_id;
    writeTraces(tracePath, records);
    callStarted = Date.now();
  });

  pi.on("before_provider_request", async (event, ctx) => {
    // Only waits, and only on the Nemotron routes. Spacing is PIGATE_NEMOTRON_RPM calls a minute.
    if (routeOfModel(ctx.model)) {
      const waited = await paceNemotron();
      waitedMs = waited;
      if (waited > 0) console.log(`pace nemotron waited_ms=${waited}`);
    }
    const payload = (event as { payload?: unknown }).payload;
    const open = records.find((record) => record.decision_id === openId);
    if (!open?.subtask_spec) return undefined;
    const applied = applySubtaskSpec(payload, open.subtask_spec);
    return applied.changed ? applied.payload : undefined;
  });

  pi.on("after_provider_response", (event, ctx) => {
    const status = (event as { status?: number }).status;
    if (typeof status !== "number") return;
    const provider = providerForModel(ctx.model?.provider ?? currentModel(ctx).provider);
    if (status >= 200 && status < 300) {
      lastStatus = null;
      errorState = { ...EMPTY_ERROR_STATE };
      return;
    }
    if (!provider) {
      lastStatus = status;
      return;
    }
    const result = nextErrorAction(status, errorState, pool.keys[provider].length || 1);
    errorState = result.state;
    if (result.action.type === "next-key") {
      const slot = rotate(pool, provider);
      applyCurrentKey(pool, provider);
      if (rebindAfterKeyRotation(result.action.type)) rebindKey = true;
      note = `rotated to ${slot} after ${status}`;
      console.log(`key switch slot=${slot} status=${status}`);
    }
    if (result.action.type === "switch-provider") {
      const from = routeOfModel(ctx.model);
      const to = from ? otherRoute(from) : null;
      if (from && to && !failedRoutes.includes(to)) {
        // Same model, other API. The next call (Pi's retry or the next turn) goes there.
        failedRoutes.push(from);
        route = to;
        errorState = { ...EMPTY_ERROR_STATE };
        logFailover(ctx, from, to, status, result.action.reason);
        return;
      }
      lastStatus = status;
      note = result.action.reason;
      console.log(`provider switch status=${status} reason=${result.action.reason}`);
    }
  });

  pi.on("tool_execution_end", (event) => {
    if (toolFailedFromEvent(event)) toolFailed = true;
  });

  pi.on("message_end", (event) => {
    const message = (event as { message?: { role?: string; usage?: unknown; stopReason?: string; errorMessage?: string } }).message;
    if (message?.role !== "assistant" || !openId) return;
    const usage = usageFromUnknown(message.usage);
    const record = records.find((item) => item.decision_id === openId);
    if (!record) return;
    if (callStarted) lastLatencyMs = Math.max(0, Date.now() - callStarted - waitedMs);
    waitedMs = 0;
    const failedCall = message.stopReason === "error";
    if (failedCall) {
      record.error = (message.errorMessage ?? "provider error").slice(0, 2000);
      // First call after a switch failed: remember it, and go back on the next call.
      if (record.action === "switch" && record.rule_id !== "switch-back-on-error") {
        const key = modelKey(record.model);
        if (!failedTargets.includes(key)) failedTargets.push(key);
        pendingFallback = { previous: record.previous_model, message: record.error };
      }
    }
    if (usage) {
      record.usage = usage;
      try {
        record.actual_usd = actualUsd(usage, priceFor(record.model));
        record.reference_usd = referenceUsd(usage, priceFor(record.model));
        referenceSpendUsd += record.reference_usd;
      } catch {
        record.reference_usd = null;
      }
      if (!failedCall) {
        lastCallAtMs = Date.now();
        cache = "warm";
        compacted = false;
      }
    }
    writeTraces(tracePath, records);
  });

  /** Post-run (not used in held-out results). The context edit is a change to Pi's context, so it gets its own trace record. */
  function logContextEdit(ctx: Ctx, entryId: string) {
    try {
      const entry = (ctx.sessionManager?.getEntries?.() ?? []).find((e: unknown) => (e as { id?: unknown }).id === entryId) as { message?: { role?: string; stopReason?: string } } | undefined;
      const session = snapshot(ctx, records.length);
      const base = decide({ ...session, routingEnabled: false, offModel: undefined });
      const why = `the first call after a switch failed (${(pendingFallback?.message ?? "provider error").slice(0, 200)}); the errored assistant message is removed so the next request does not carry it and the run can go back to the previous model`;
      const record = traceFromDecision(
        { ...base, ruleId: "switch-back-on-error", action: "stay", model: session.current, switchLosses: [], reason: `context edit: ${why}`, error: pendingFallback?.message ?? null },
        { decisionId: `${taskId}-${records.length + 1}`, ts: new Date().toISOString(), taskId, turnIndex: session.turnIndex, route: session.current.tier === "lower" ? route : session.current.provider },
      );
      record.context_edit = { removed_entry_id: entryId, removed_role: entry?.message?.role ?? "unknown", removed_stop_reason: entry?.message?.stopReason ?? null, why };
      records.push(record);
      writeTraces(tracePath, records);
    } catch {
      // The edit itself must still happen; a failed log line is not a reason to skip it.
    }
  }

  // A 400 is not retried, so the run would end here. Drop the failed message from the
  // context and ask for one more request; the next turn_start sends it back to the old model.
  pi.on("agent_before_settle", (event, ctx) => {
    if (!pendingFallback || fallbackKicked) return undefined;
    const id = lastErrorEntryId(ctx.sessionManager?.getEntries?.());
    if (!id) return undefined;
    fallbackKicked = true;
    logContextEdit(ctx, id);
    const entries = (event as { entries?: unknown[] }).entries ?? [];
    return { entries: [...entries, { type: "context_edit", targetId: id, replacement: null }], continue: true };
  });

  pi.on("agent_end", (_event, ctx) => {
    const receipt = buildReceipt(records);
    const path = join(process.env.PIGATE_TRACE_DIR || "traces", `${taskId}.receipt.json`);
    writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
    say(ctx, formatReceipt(receipt));
  });


  /** Policy decides, then the child runs. Returns the child's text, or null when the policy refused. */
  async function startSubtask(spec: string, signal: AbortSignal | undefined, ctx: Ctx): Promise<string | null> {
    const session: Session = { ...snapshot(ctx, records.length), switchError: null };
    let decision;
    try {
      decision = decideEscalation(session, spec);
    } catch (error) {
      decision = decide({ ...session, routingEnabled: false, offModel: undefined });
      decision = { ...decision, ruleId: "stay-on-error", action: "stay" as const, reason: `escalate threw: ${(error as Error).message}` };
    }
    const record = traceFromDecision(decision, {
      decisionId: `${taskId}-${records.length + 1}`,
      ts: new Date().toISOString(),
      taskId,
      turnIndex: session.turnIndex,
      route: decision.model.tier === "lower" ? route : decision.model.provider,
    });
    records.push(record);
    writeTraces(tracePath, records);
    if (decision.action !== "subtask") return null;
    subtasksRun += 1;
    const result = await runSubtask(spec, decision.model, { cwd: ctx.cwd ?? process.cwd(), signal, taskId, command: piCommand });
    record.usage = result.usage;
    record.error = result.error;
    if (result.usage) {
      record.actual_usd = actualUsd(result.usage, priceFor(record.model));
      record.reference_usd = referenceUsd(result.usage, priceFor(record.model));
      referenceSpendUsd += record.reference_usd;
      try {
        pi.appendUsage?.({ kind: "subagent", provider: record.model.provider, model: record.model.id, note: "pigate sub-task" });
      } catch {
        // Usage is already in the trace. Pi's own footer total is a convenience.
      }
    }
    writeTraces(tracePath, records);
    const failure = result.error ? `\n\n(sub-task problem: ${result.error})` : "";
    return `${result.text || "(the sub-task returned no text)"}${failure}`;
  }

  // The main session cannot step up after a tool call, so the plugin starts the sub-task itself.
  // turn_end runs before the next request; the result is appended as one message, nothing is rewritten.
  pi.on("turn_end", async (_event, ctx) => {
    if (!wantSubtask) return undefined;
    wantSubtask = false;
    const event = _event as { entries?: unknown[]; outcome?: string };
    if (event.outcome !== undefined && event.outcome !== "completed") return undefined; // a failed call is retried, not handed off
    const spec = buildHandoffSpec(ctx.sessionManager?.getEntries?.() ?? []);
    const text = await startSubtask(spec, ctx.signal, ctx);
    if (text === null) return undefined;
    const content =
      "A sub-task on a stronger model (fresh context, started from a written hand-off of the task and your last tool results) has run. " +
      "It may have edited files in the working directory, so re-read a file before you edit it. Its reply:\n\n" +
      text;
    return {
      entries: [...(event.entries ?? []), { type: "custom_message", customType: "pigate-subtask", content, display: true }],
      continue: true,
    };
  });

  pi.registerCommand("route", {
    description: "Show the latest routing decisions",
    handler: (_args, ctx) => {
      const recent = records.slice(-5);
      if (recent.length === 0) {
        say(ctx, "No routing decisions yet.");
        return;
      }
      for (const record of recent) {
        const stay = record.stay_estimate.usd;
        const next = record.switch_estimate.usd;
        say(
          ctx,
          `turn ${record.turn_index} ${record.action} ${record.model.tier} rule ${record.rule_id} stay ${money(stay)} switch ${money(next)} — ${record.reason}`,
        );
      }
    },
  });

  pi.registerCommand("route-off", {
    description: "Stop routing and pin the configured model (A and Best: the higher model; B: the lower model)",
    handler: (_args, ctx) => {
      routingEnabled = false;
      say(ctx, `Routing is off. The next call switches to the pinned ${mode() === "B" ? "lower" : "higher"} model and stays there until you start a new session.`);
    },
  });
}

function money(value: number | null): string {
  return value === null ? "n/a" : `$${value.toFixed(6)}`;
}
