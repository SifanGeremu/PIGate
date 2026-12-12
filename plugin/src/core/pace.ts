/**
 * Spaces out calls so a per-minute limit is not hit. It only waits. It never changes a request.
 * ponytail: one in-process queue. A sub-task is a separate Pi process with its own queue, so the
 * parent and child can together exceed the limit; the parent is blocked while the child runs, so
 * in practice they do not overlap.
 */
export function makePacer(
  rpm: number,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): () => Promise<number> {
  const gap = rpm > 0 ? 60000 / rpm : 0;
  let next = 0;
  return async () => {
    const t = now();
    const at = Math.max(t, next);
    next = at + gap;
    if (at > t) await sleep(at - t);
    return at - t;
  };
}
