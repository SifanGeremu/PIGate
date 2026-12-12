import type { TurnClass } from "../core/types.ts";

const PATH_RE = /(?:^|[\s"'`(])((?:[\w.@+-]+\/)*[\w.@+-]+\.(?:ts|tsx|js|jsx|py|go|rb|java|rs|md))\b/g;

export function pathsIn(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(PATH_RE)) found.add(match[1]);
  return [...found];
}

/** Only a leading TURN: marker. A sentence in the task cannot set this. */
export function turnClassIn(text: string): TurnClass {
  const match = text.match(/^\s*TURN:\s*(review|plan)\b/i);
  if (!match) return "code";
  return match[1].toLowerCase() === "plan" ? "plan" : "review";
}

export function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part && typeof part.text === "string") return part.text;
      return "";
    })
    .join("");
}

/** Pull user text out of Pi session entries. Unknown shapes yield "". */
export function userTextFromEntries(entries: unknown): string {
  if (!Array.isArray(entries)) return "";
  const parts: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { message?: { role?: string; content?: unknown }; role?: string; content?: unknown };
    const message = record.message ?? record;
    if ((message.role ?? record.role) !== "user") continue;
    const text = textOfContent(message.content ?? record.content);
    if (text) parts.push(text);
  }
  return parts.join("\n");
}

function messageOf(entry: unknown): { role?: string; content?: unknown; stopReason?: string } | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as { message?: unknown };
  const message = record.message ?? entry;
  return message && typeof message === "object" ? (message as { role?: string; content?: unknown; stopReason?: string }) : null;
}

/** True when the history has any tool call or tool result. */
export function toolCallsIn(entries: unknown): boolean {
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => {
    const message = messageOf(entry);
    if (message?.role === "toolResult") return true;
    return (
      message?.role === "assistant" &&
      Array.isArray(message.content) &&
      message.content.some((part) => part && typeof part === "object" && (part as { type?: string }).type === "toolCall")
    );
  });
}

/** Entry id of the newest assistant message that ended in a provider error. */
export function lastErrorEntryId(entries: unknown): string | null {
  if (!Array.isArray(entries)) return null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const message = messageOf(entries[i]);
    if (message?.role === "assistant" && message.stopReason === "error") {
      const id = (entries[i] as { id?: unknown }).id;
      return typeof id === "string" ? id : null;
    }
  }
  return null;
}
