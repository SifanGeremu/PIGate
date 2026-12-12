import { textOfContent, userTextFromEntries } from "./snapshot.ts";

const TASK_CHARS = 6000;
const OUTPUT_CHARS = 2500;
const NOTE_CHARS = 1000;
const LAST_RESULTS = 3;

interface Msg {
  role?: string;
  content?: unknown;
  toolName?: string;
  isError?: boolean;
}

function msgOf(entry: unknown): Msg | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as { message?: unknown };
  const message = record.message ?? entry;
  return message && typeof message === "object" ? (message as Msg) : null;
}

/** Keep the end of long text: for a test run or a build log, the end is where the failure is. */
function tail(text: string, max: number): string {
  return text.length <= max ? text : `[cut to the last ${max} characters]\n${text.slice(-max)}`;
}

function toolCalls(content: unknown): { name?: string; arguments?: Record<string, unknown> }[] {
  if (!Array.isArray(content)) return [];
  return content.filter((part) => part && typeof part === "object" && (part as { type?: string }).type === "toolCall");
}

/**
 * The written spec for an automatic sub-task. No model writes it: it is the task as the user gave it,
 * the files the main session touched, its last tool results, and its last words, cut to fixed sizes.
 * The sub-task sees nothing else, and the trace stores this exact text.
 */
export function buildHandoffSpec(entries: unknown[]): string {
  const task = userTextFromEntries(entries).slice(0, TASK_CHARS);
  const results: { name: string; failed: boolean; text: string }[] = [];
  const files = new Set<string>();
  let lastNote = "";
  for (const entry of entries) {
    const message = msgOf(entry);
    if (!message) continue;
    if (message.role === "assistant") {
      const text = textOfContent(message.content);
      if (text.trim()) lastNote = text.trim();
      for (const call of toolCalls(message.content)) {
        const path = call.arguments?.path;
        if ((call.name === "edit" || call.name === "write") && typeof path === "string") files.add(path);
      }
    } else if (message.role === "toolResult") {
      results.push({ name: message.toolName ?? "tool", failed: message.isError === true, text: textOfContent(message.content) });
    }
  }
  const shown = results.slice(-LAST_RESULTS).map((r) => `--- ${r.name}${r.failed ? " (failed)" : ""}\n${tail(r.text, OUTPUT_CHARS)}`);
  return [
    "You are taking over one stuck part of a coding task from another agent. You do not have its conversation. The repository is the current working directory and it already holds the other agent's edits.",
    `The task as it was given to the other agent:\n${task}`,
    files.size ? `Files the other agent edited or wrote:\n${[...files].join("\n")}` : "The other agent has not edited a file yet.",
    shown.length ? `Its last tool results:\n${shown.join("\n")}` : "It has no tool results yet.",
    lastNote ? `Its last message:\n${tail(lastNote, NOTE_CHARS)}` : "",
    "What to do: find why the task is not done, fix it in the repository, run the relevant tests, and reply with a short summary of what you changed and whether the tests pass.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
