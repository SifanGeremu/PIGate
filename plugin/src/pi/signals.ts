/** True when a tool failed even if Pi left isError unset. */
export function toolFailedFromEvent(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const record = event as Record<string, unknown>;
  if (record.isError === true) return true;
  const result = record.result;
  if (result && typeof result === "object" && (result as { isError?: boolean }).isError === true) return true;
  if (badExit(record.exitCode) || badExit(record.exit_code)) return true;
  if (badExit(nestedExit(record.details)) || badExit(nestedExit(result))) return true;
  return exitCodeInText(textOf(record.content)) || exitCodeInText(textOf(result));
}

/** How many compaction entries are already in the session. */
export function compactionMarks(entries: unknown[]): number {
  let count = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { type?: string; compaction?: unknown; compactionEntry?: unknown };
    if (record.type === "compaction" || record.compaction || record.compactionEntry) count += 1;
  }
  return count;
}

/** A key rotation stays on the same model, so the client has to be rebuilt. */
export function rebindAfterKeyRotation(actionType: string): boolean {
  return actionType === "next-key";
}

function badExit(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value !== 0;
}

function nestedExit(value: unknown): unknown {
  if (!value || typeof value !== "object") return undefined;
  const record = value as { exitCode?: unknown; exit_code?: unknown; details?: unknown };
  if (record.exitCode !== undefined || record.exit_code !== undefined) {
    return record.exitCode ?? record.exit_code;
  }
  if (record.details && typeof record.details === "object") {
    const details = record.details as { exitCode?: unknown; exit_code?: unknown };
    return details.exitCode ?? details.exit_code;
  }
  return undefined;
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) return value.map(textOf).join("\n");
  const record = value as { content?: unknown; text?: unknown };
  if (typeof record.text === "string") return record.text;
  if (record.content !== undefined) return textOf(record.content);
  return "";
}

function exitCodeInText(text: string): boolean {
  const match = text.match(/^Exit code:\s*(\d+)\s*$/m);
  if (!match) return false;
  return Number(match[1]) !== 0;
}
