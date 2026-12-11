/** The only request rewrite. No spec means the payload is left alone. */

export function findSubtaskSpec(text: string): string | null {
  const match = text.match(/(?:^|\n)\s*SUBTASK:\s*(.+)\s*$/m);
  if (!match) return null;
  const spec = match[1].trim();
  return spec.length > 0 ? spec : null;
}

interface Message {
  role?: string;
  content?: unknown;
}

function isMessage(value: unknown): value is Message {
  return !!value && typeof value === "object";
}

/**
 * Appends the spec to the last user message when that content is a string
 * or a list of text parts. Any other shape is left unchanged.
 */
export function applySubtaskSpec(payload: unknown, spec: string | null): { changed: boolean; payload: unknown } {
  if (!spec || !payload || typeof payload !== "object") return { changed: false, payload };
  const record = payload as { messages?: unknown; contents?: unknown };
  const key = Array.isArray(record.messages) ? "messages" : Array.isArray(record.contents) ? "contents" : null;
  if (!key) return { changed: false, payload };
  const messages = record[key] as unknown[];
  if (messages.length === 0) return { changed: false, payload };
  const last = messages[messages.length - 1];
  if (!isMessage(last)) return { changed: false, payload };
  const note = `\n\nSub-task spec: ${spec}`;
  if (typeof last.content === "string") {
    const copy = structuredClone(record) as { messages?: Message[]; contents?: Message[] };
    const list = copy[key] as Message[];
    const target = list[list.length - 1];
    target.content = `${last.content}${note}`;
    return { changed: true, payload: copy };
  }
  if (Array.isArray(last.content) && last.content.every((part) => part && typeof part === "object" && "text" in part)) {
    const copy = structuredClone(record) as { messages?: Message[]; contents?: Message[] };
    const list = copy[key] as Message[];
    const target = list[list.length - 1];
    (target.content as { text: string }[]).push({ text: note.trim() });
    return { changed: true, payload: copy };
  }
  return { changed: false, payload };
}
