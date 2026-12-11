export type ErrorAction =
  | { type: "switch-provider"; status: 413 | 429 | 503; reason: string }
  | { type: "backoff"; status: 429; attempt: number; delayMs: number }
  | { type: "retry"; status: 503; attempt: number; delayMs: number }
  | { type: "next-key"; status: 429 | 503 }
  | { type: "stay"; status: number; reason: string };

export interface ErrorState {
  status: number | null;
  attempt: number;
  keysTried: number;
}

export const EMPTY_ERROR_STATE: ErrorState = { status: null, attempt: 0, keysTried: 0 };

/**
 * 413: do not retry the same payload.
 * 429: backoff, then the next key, then the other provider.
 * 503: a few retries, then the next key, then the other provider.
 * keyCount is how many keys the current provider has. One key still backoffs, then switches provider.
 */
export function nextErrorAction(
  status: number,
  state: ErrorState,
  keyCount: number,
): { action: ErrorAction; state: ErrorState } {
  if (status === 413) {
    return {
      action: { type: "switch-provider", status: 413, reason: "payload too large; do not retry the same size" },
      state: { status: 413, attempt: state.attempt, keysTried: state.keysTried },
    };
  }

  if (status === 429) {
    const base = state.status === 429 ? state : { status: 429, attempt: 0, keysTried: 0 };
    if (base.attempt < 2) {
      const attempt = base.attempt + 1;
      return {
        action: { type: "backoff", status: 429, attempt, delayMs: 250 * 2 ** (attempt - 1) },
        state: { status: 429, attempt, keysTried: base.keysTried },
      };
    }
    if (base.keysTried + 1 < keyCount) {
      return {
        action: { type: "next-key", status: 429 },
        state: { status: 429, attempt: base.attempt, keysTried: base.keysTried + 1 },
      };
    }
    return {
      action: { type: "switch-provider", status: 429, reason: "rate limit and no further key" },
      state: { status: 429, attempt: base.attempt, keysTried: base.keysTried },
    };
  }

  if (status === 503) {
    const base = state.status === 503 ? state : { status: 503, attempt: 0, keysTried: state.keysTried };
    if (base.attempt < 2) {
      const attempt = base.attempt + 1;
      return {
        action: { type: "retry", status: 503, attempt, delayMs: 200 * attempt },
        state: { status: 503, attempt, keysTried: base.keysTried },
      };
    }
    if (base.keysTried + 1 < keyCount) {
      return {
        action: { type: "next-key", status: 503 },
        state: { status: 503, attempt: base.attempt, keysTried: base.keysTried + 1 },
      };
    }
    return {
      action: { type: "switch-provider", status: 503, reason: "provider stayed unavailable" },
      state: { status: 503, attempt: base.attempt, keysTried: base.keysTried },
    };
  }

  return {
    action: { type: "stay", status, reason: "unhandled status" },
    state,
  };
}
