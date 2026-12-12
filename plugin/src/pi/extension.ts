import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { decide } from "../core/decide.ts";
import { decideEscalation } from "../core/escalate.ts";
import { priceFor } from "../core/cost.ts";
import { modelKey, type ModelRef, type RouteMode, type Session } from "../core/types.ts";
import { HIGHER_MODEL, LOWER_MODEL } from "../core/engines/models.ts";
import { EMPTY_ERROR_STATE, nextErrorAction, type ErrorState } from "../keys/errors.ts";
import { applyCurrentKey, loadPool, providerForModel, rotate } from "../keys/pool.ts";
import { actualUsd, referenceUsd } from "../prices.ts";
import { runSubtask } from "./escalate.ts";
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
  registerTool(tool: unknown): void;
  appendUsage?(record: unknown): void;
}

interface Ctx {
  cwd?: string;
  model?: { provider?: string; id?: string } | null;
  modelRegistry?: { find?: (provider: string, id: string) => unknown };
  ui?: { notify?: (message: string, level?: string) => void };
  sessionManager?: { getEntries?: () => unknown[] };
  getContextUsage?: () => { tokens?: number } | null;
}

/**
 * Thin Pi adapter. Routing runs at turn_start via setModel, which is before
 * Pi binds the provider client. before_provider_request does not change the
 * model. The only payload edit is a SUBTASK: spec.
 */
export default function pigate(pi: PiApi) {
  const pool = loadPool();
  let routingEnabled = process.env.PIGATE_OFF !== "1";
  let cache: "warm" | "cold" = "cold";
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
  const taskId = process.env.PIGATE_TASK_ID || "local";
  const piCommand = process.env.PIGATE_PI_COMMAND || undefined; // tests only: a fake Pi for the sub-task
  const tracePath = join(process.env.PIGATE_TRACE_DIR || "traces", `${taskId}.jsonl`);

  function mode(): RouteMode {
    const raw = process.env.PIGATE_MODE ?? "Best";
    if (raw === "A" || raw === "B" || raw === "Best") return raw;
    return "Best";
  }

  function currentModel(ctx: Ctx): ModelRef {
    const provider = ctx.model?.provider;
    const id = ctx.model?.id;
    if (provider === HIGHER_MODEL.provider && id === HIGHER_MODEL.id) return HIGHER_MODEL;
    if (provider === LOWER_MODEL.provider && id === LOWER_MODEL.id) return LOWER_MODEL;
    if (provider && id) return { provider, id, tier: provider === "google" ? "higher" : "lower" };
    return mode() === "A" ? HIGHER_MODEL : LOWER_MODEL;
  }

  function say(ctx: Ctx, message: string) {
    ctx.ui?.notify?.(message, "info");
    console.log(message);
  }

  pi.on("session_start", () => {
    cache = "cold";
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
  });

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
    const provider = providerForModel(current.provider);
    const keySlot = provider ? applyCurrentKey(pool, provider) : `${current.provider}#none`;
    return {
      turnIndex,
      mode: mode(),
      routingEnabled,
      current,
      cache,
      compacted,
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
      decision = decide({ ...session, routingEnabled: false });
      decision = { ...decision, ruleId: "stay-on-error", reason: `decide threw: ${(error as Error).message}`, action: "stay", model: current };
    }
    if (note) decision = { ...decision, reason: `${decision.reason} (${note})` };
    note = "";
    const spec = findSubtaskSpec(taskText);
    if (spec) decision = { ...decision, subtaskSpec: spec };

    if (decision.action === "switch") {
      const target = providerForModel(decision.model.provider);
      if (target) decision = { ...decision, keySlot: applyCurrentKey(pool, target) };
      const found = ctx.modelRegistry?.find?.(decision.model.provider, decision.model.id);
      const ok = found ? await pi.setModel(found) : false;
      if (ok) rebindKey = false;
      if (!ok) {
        decision = {
          ...decision,
          action: "stay",
          model: current,
          ruleId: "stay-on-error",
          switchLosses: [],
          reason: `setModel failed for ${decision.model.provider}/${decision.model.id}; staying`,
        };
      }
    } else if (rebindKey) {
      const found = ctx.modelRegistry?.find?.(current.provider, current.id);
      const ok = found ? await pi.setModel(found) : false;
      if (ok) rebindKey = false;
      else decision = { ...decision, reason: `${decision.reason} (key rebind failed)` };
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
    });
    records.push(record);
    openId = record.decision_id;
    writeTraces(tracePath, records);
    callStarted = Date.now();
  });

  pi.on("before_provider_request", (event) => {
    const payload = (event as { payload?: unknown }).payload;
    const open = records.find((record) => record.decision_id === openId);
    if (!open?.subtask_spec) return undefined;
    const applied = applySubtaskSpec(payload, open.subtask_spec);
    return applied.changed ? applied.payload : undefined;
  });

  pi.on("after_provider_response", (event, ctx) => {
    const status = (event as { status?: number }).status;
    if (typeof status !== "number") return;
    const provider = providerForModel(currentModel(ctx).provider);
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
    if (callStarted) lastLatencyMs = Date.now() - callStarted;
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
      record.actual_usd = actualUsd();
      try {
        record.reference_usd = referenceUsd(usage, priceFor(record.model));
        referenceSpendUsd += record.reference_usd;
      } catch {
        record.reference_usd = null;
      }
      if (!failedCall) {
        cache = "warm";
        compacted = false;
      }
    }
    writeTraces(tracePath, records);
  });

  // A 400 is not retried, so the run would end here. Drop the failed message from the
  // context and ask for one more request; the next turn_start sends it back to the old model.
  pi.on("agent_before_settle", (event, ctx) => {
    if (!pendingFallback || fallbackKicked) return undefined;
    const id = lastErrorEntryId(ctx.sessionManager?.getEntries?.());
    if (!id) return undefined;
    fallbackKicked = true;
    const entries = (event as { entries?: unknown[] }).entries ?? [];
    return { entries: [...entries, { type: "context_edit", targetId: id, replacement: null }], continue: true };
  });

  pi.on("agent_end", (_event, ctx) => {
    const receipt = buildReceipt(records);
    const path = join(process.env.PIGATE_TRACE_DIR || "traces", `${taskId}.receipt.json`);
    writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
    say(ctx, formatReceipt(receipt));
  });


  async function escalate(spec: string, signal: AbortSignal | undefined, ctx: Ctx): Promise<string> {
    const session: Session = { ...snapshot(ctx, records.length), switchError: null };
    let decision;
    try {
      decision = decideEscalation(session, spec);
    } catch (error) {
      decision = decide({ ...session, routingEnabled: false });
      decision = { ...decision, ruleId: "stay-on-error", action: "stay" as const, reason: `escalate threw: ${(error as Error).message}` };
    }
    const record = traceFromDecision(decision, {
      decisionId: `${taskId}-${records.length + 1}`,
      ts: new Date().toISOString(),
      taskId,
      turnIndex: session.turnIndex,
    });
    records.push(record);
    writeTraces(tracePath, records);
    if (decision.action !== "subtask") {
      return `Escalation refused (${decision.ruleId}): ${decision.reason}. Keep working on this yourself.`;
    }
    const result = await runSubtask(spec, decision.model, { cwd: ctx.cwd ?? process.cwd(), signal, taskId, command: piCommand });
    record.usage = result.usage;
    record.error = result.error;
    if (result.usage) {
      record.actual_usd = actualUsd();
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

  if (mode() === "Best" && process.env.PIGATE_SUBTASK !== "1") {
    pi.registerTool({
      name: "escalate",
      label: "Escalate",
      description:
        "Hand one self-contained sub-task to a stronger model that starts with a fresh context. " +
        "It sees only the spec you write, not this conversation, so name the files, the change wanted, and how to check it. " +
        "The router may refuse. The answer comes back as text; the sub-task can edit files in the working directory.",
      promptSnippet: "Hand a self-contained sub-task to a stronger model with a fresh context",
      promptGuidelines: [
        "Use escalate only after repeated failed attempts at the same problem, and write the spec so it can be done without this conversation.",
      ],
      parameters: {
        type: "object",
        properties: { spec: { type: "string", description: "The full written spec for the sub-task." } },
        required: ["spec"],
      },
      async execute(_id: string, params: { spec?: string }, signal: AbortSignal | undefined, _update: unknown, ctx: Ctx) {
        const text = await escalate(String(params?.spec ?? ""), signal, ctx);
        return { content: [{ type: "text", text }], details: undefined };
      },
    });
  }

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
    description: "Stop routing and stay on the current model",
    handler: (_args, ctx) => {
      routingEnabled = false;
      say(ctx, "Routing is off. The current model stays until you start a new session.");
    },
  });
}

function money(value: number | null): string {
  return value === null ? "n/a" : `$${value.toFixed(6)}`;
}
