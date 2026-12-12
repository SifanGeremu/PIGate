import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pigate from "../plugin/src/pi/extension.ts";
import { readTraces } from "../plugin/src/pi/traces.ts";

/** A stand-in for Pi's extension API. It records handlers and tools and runs them on demand. */
export function fakePi(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pigate-ext-"));
  const saved = { ...process.env };
  Object.assign(process.env, { PIGATE_TRACE_DIR: dir, PIGATE_TASK_ID: "t", PIGATE_MODE: "Best", PIGATE_ROUTE_PREFLIGHT: "off", ...env });
  delete process.env.PIGATE_OFF;
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const tools = new Map<string, { execute: (...args: unknown[]) => Promise<unknown> }>();
  const setModelCalls: { provider: string; id: string }[] = [];
  const ctx = {
    model: { provider: "openrouter", id: "nvidia/nemotron-3-ultra-550b-a55b:free" } as { provider: string; id: string },
    entries: [] as unknown[],
    usageTokens: 33_000,
    modelRegistry: { find: (provider: string, id: string) => ({ provider, id }) },
    sessionManager: { getEntries: () => ctx.entries },
    getContextUsage: () => ({ tokens: ctx.usageTokens }),
    ui: { notify() {} },
  };
  const api = {
    on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => void handlers.set(event, handler),
    registerCommand() {},
    registerTool: (tool: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) => void tools.set(tool.name, tool),
    appendUsage() {},
    setThinkingLevel() {},
    async setModel(model: { provider: string; id: string }) {
      setModelCalls.push(model);
      ctx.model = model;
      return true;
    },
  };
  pigate(api as never);
  process.env = saved;
  return {
    ctx,
    tools,
    setModelCalls,
    fire: (event: string, payload: unknown = {}) => handlers.get(event)?.(payload, ctx),
    traces: () => readTraces(join(dir, "t.jsonl")),
    dir,
  };
}

export const USER = { type: "message", id: "u1", message: { role: "user", content: "fix the race condition in the loop" } };
export const CALL = {
  type: "message",
  id: "a1",
  message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }], stopReason: "toolUse" },
};
export const FAILED = { type: "message", id: "a2", message: { role: "assistant", content: [], stopReason: "error" } };
