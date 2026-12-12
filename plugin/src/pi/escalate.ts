import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelRef } from "../core/types.ts";
import { usageFromUnknown, type UsageReport } from "./traces.ts";

export interface SubtaskResult {
  text: string;
  /** Sum over every assistant message the child reported. Null if it reported none. */
  usage: UsageReport | null;
  turns: number;
  stopReason: string | null;
  error: string | null;
}

/** Reads the child's `--mode json` output: one JSON event a line. Anything else is skipped. */
export function parseSubtaskOutput(stdout: string): SubtaskResult {
  const result: SubtaskResult = { text: "", usage: null, turns: 0, stopReason: null, error: null };
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let event: { type?: string; message?: { role?: string; content?: unknown; usage?: unknown; stopReason?: string; errorMessage?: string } };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const message = event.message;
    if (event.type !== "message_end" || message?.role !== "assistant") continue;
    result.turns += 1;
    result.stopReason = message.stopReason ?? null;
    result.error = message.stopReason === "error" ? (message.errorMessage ?? "provider error") : null;
    const usage = usageFromUnknown(message.usage);
    if (usage) {
      const sum = result.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      result.usage = {
        input: sum.input + usage.input,
        output: sum.output + usage.output,
        cacheRead: sum.cacheRead + usage.cacheRead,
        cacheWrite: sum.cacheWrite + usage.cacheWrite,
      };
    }
    const text = Array.isArray(message.content)
      ? message.content.map((part) => (part && typeof part === "object" && (part as { type?: string }).type === "text" ? (part as { text?: string }).text ?? "" : "")).join("")
      : "";
    if (text) result.text = text;
  }
  return result;
}

export function subtaskArgs(spec: string, model: ModelRef): string[] {
  return ["--mode", "json", "-p", "--no-session", "--provider", model.provider, "--model", model.id, "--thinking", "high", spec];
}

/** Same Pi that is running now, so the child is the pinned 1.9.1 too. */
function piInvocation(args: string[], override?: string): { command: string; args: string[] } {
  if (override) return { command: override, args }; // tests point this at a fake
  const script = process.argv[1];
  if (script && existsSync(script)) return { command: process.execPath, args: [script, ...args] };
  return { command: "pi", args };
}

/**
 * Runs one fresh-context Pi on the higher model. The child routes nothing (config A, no
 * escalate tool) and writes its own trace to a temp folder, so its calls are counted once,
 * in the parent's record.
 */
export function runSubtask(spec: string, model: ModelRef, options: { cwd: string; signal?: AbortSignal; taskId: string; timeoutMs?: number; command?: string }): Promise<SubtaskResult> {
  const { command, args } = piInvocation(subtaskArgs(spec, model), options.command);
  const signals = [AbortSignal.timeout(options.timeoutMs ?? 15 * 60_000)];
  if (options.signal) signals.push(options.signal);
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      signal: AbortSignal.any(signals),
      env: {
        ...process.env,
        PIGATE_MODE: "A",
        PIGATE_SUBTASK: "1",
        PIGATE_TASK_ID: `${options.taskId}-sub`,
        PIGATE_TRACE_DIR: join(tmpdir(), "pigate-subtask"),
      },
    });
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    const done = (failure: string | null) => {
      const result = parseSubtaskOutput(stdout);
      if (failure && !result.error) result.error = `${failure}${stderr ? `: ${stderr.slice(-500)}` : ""}`;
      resolve(result);
    };
    child.on("error", (error) => done(`sub-task process failed: ${error.message}`));
    child.on("close", (code) => done(code === 0 ? null : `sub-task exited with code ${code}`));
  });
}
