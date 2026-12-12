import assert from "node:assert/strict";
import { test } from "node:test";
import { makePacer } from "../plugin/src/core/pace.ts";

test("a pacer lets 4 calls a minute through 15 seconds apart", async () => {
  let clock = 0;
  const slept: number[] = [];
  const wait = makePacer(4, () => clock, async (ms) => { slept.push(ms); clock += ms; });
  const waits = [await wait(), await wait(), await wait()];
  assert.deepEqual(waits, [0, 15000, 15000]);
  clock += 60000; // a quiet minute: no wait
  assert.equal(await wait(), 0);
  assert.equal(slept.length, 2);
});

test("rpm 0 means no pacing", async () => {
  const wait = makePacer(0, () => 0, async () => assert.fail("must not sleep"));
  assert.equal(await wait(), 0);
  assert.equal(await wait(), 0);
});
