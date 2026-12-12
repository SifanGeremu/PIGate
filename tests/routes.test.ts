import assert from "node:assert/strict";
import { test } from "node:test";
import { priceFor } from "../plugin/src/core/cost.ts";
import { ROUTES, freeRemainingFrom, otherRoute, routeOfModel, startRoute } from "../plugin/src/core/routes.ts";
import { buildReceipt } from "../plugin/src/pi/receipt.ts";
import { CALL, USER, fakePi } from "./fakepi.ts";

test("both routes are one Nemotron with one reference price", () => {
  assert.equal(priceFor(ROUTES.nvidia), priceFor(ROUTES.openrouter));
  assert.equal(routeOfModel(ROUTES.nvidia), "nvidia");
  assert.equal(routeOfModel({ provider: "google", id: "gemini-4-hydrogen" }), null);
  assert.equal(otherRoute("nvidia"), "openrouter");
});

test("a run starts on OpenRouter only if its free requests can cover an estimated run", () => {
  assert.equal(startRoute(55, 61), "nvidia");
  assert.equal(startRoute(0, 61), "nvidia");
  assert.equal(startRoute(61, 61), "openrouter");
  assert.equal(startRoute(null, 61), "openrouter");
  assert.equal(freeRemainingFrom({ data: { free_model_daily_requests: { used: 55, limit: 50, remaining: 0 } } }), 0);
  assert.equal(freeRemainingFrom({ data: {} }), null);
  assert.equal(freeRemainingFrom(null), null);
});

async function turn(pi: ReturnType<typeof fakePi>, index: number) {
  pi.ctx.entries = [{ ...USER, message: { role: "user", content: "tidy the loop module" } }];
  await pi.fire("turn_start", { turnIndex: index });
}

test("429s on one route back off, then fail over to the other route, logged and not counted as a switch", async () => {
  const pi = fakePi();
  pi.fire("session_start", {});
  await turn(pi, 0);
  for (let i = 0; i < 2; i++) pi.fire("after_provider_response", { status: 429 }); // two backoffs
  assert.equal(pi.traces().length, 1, "no failover yet");
  pi.fire("after_provider_response", { status: 429 }); // the handler gives up on this route
  const failover = pi.traces().at(-1)!;
  assert.equal(failover.rule_id, "provider-failover");
  assert.equal(failover.action, "failover");
  assert.equal(failover.route, "nvidia");
  assert.equal(failover.error, "HTTP 429");
  assert.equal(failover.usage, null);
  assert.equal(pi.setModelCalls.length, 0, "the model changes at the next call, not inside the failed one");

  await turn(pi, 1);
  assert.equal(pi.setModelCalls.at(-1)?.provider, "nvidia");
  const next = pi.traces().at(-1)!;
  assert.equal(next.route, "nvidia");
  assert.equal(next.model.provider, "openrouter", "the logical model is unchanged");
  assert.notEqual(next.action, "switch");
  assert.equal(buildReceipt(pi.traces()).switches, 0);
});

test("413 fails over at once, and a second route failure does not loop", async () => {
  const pi = fakePi();
  pi.fire("session_start", {});
  await turn(pi, 0);
  pi.fire("after_provider_response", { status: 413 });
  assert.equal(pi.traces().at(-1)!.rule_id, "provider-failover");
  await turn(pi, 1); // now on nvidia
  const before = pi.traces().length;
  pi.fire("after_provider_response", { status: 413 }); // nvidia fails too, openrouter already failed
  assert.equal(pi.traces().length, before, "no second failover record");
});

test("config A never starts a Nemotron failover", async () => {
  const pi = fakePi({ PIGATE_MODE: "A" });
  pi.fire("session_start", {});
  pi.ctx.entries = [USER, CALL];
  await pi.fire("turn_start", { turnIndex: 0 });
  assert.equal(pi.traces().filter((r) => r.rule_id === "provider-failover").length, 0);
});
