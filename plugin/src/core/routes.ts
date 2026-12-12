import { LOWER_MODEL } from "./engines/models.ts";
import type { ModelRef } from "./types.ts";

/**
 * Two ways to reach the same Nemotron model. They are one model for pricing, floors and the
 * switch count. Moving between them is a provider failover, never a model switch.
 */
export type Route = "openrouter" | "nvidia";

export const ROUTES: Record<Route, ModelRef> = {
  openrouter: LOWER_MODEL,
  nvidia: { provider: "nvidia", id: "nvidia/nemotron-3-ultra-550b-a55b", tier: "lower" },
};

/** Trace rule id for a route change. It is not a model switch. */
export const FAILOVER_RULE = "provider-failover";

export function routeOfModel(model: { provider?: string; id?: string } | null | undefined): Route | null {
  for (const route of Object.keys(ROUTES) as Route[]) {
    if (model?.provider === ROUTES[route].provider && model?.id === ROUTES[route].id) return route;
  }
  return null;
}

export function otherRoute(route: Route): Route {
  return route === "openrouter" ? "nvidia" : "openrouter";
}

/** The `free_model_daily_requests.remaining` of OpenRouter's GET /api/v1/key, or null if it is not there. */
export function freeRemainingFrom(body: unknown): number | null {
  const remaining = (body as { data?: { free_model_daily_requests?: { remaining?: unknown } } } | null)?.data?.free_model_daily_requests?.remaining;
  return typeof remaining === "number" && Number.isFinite(remaining) ? remaining : null;
}

/**
 * Where a run starts. OpenRouter publishes how many free requests are left today; NVIDIA does not
 * publish a number. So OpenRouter starts only if it can cover an estimated run, and anything else
 * (a smaller number, or no answer from the check) is judged by the number, with unknown meaning "try it".
 */
export function startRoute(openrouterRemaining: number | null, estimatedCalls: number): Route {
  if (openrouterRemaining !== null && openrouterRemaining < estimatedCalls) return "nvidia";
  return "openrouter";
}
