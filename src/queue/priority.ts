import type { ApiKeyScopes } from "../types";

// [fork] W31: call priority. The key sets the default and the maximum; the
// OpenAI `service_tier` field can only lower it for one request.
export type Priority = "high" | "normal" | "low";

/** Highest first. */
export const PRIORITIES: readonly Priority[] = ["high", "normal", "low"];

export function keyPriority(scopes: ApiKeyScopes): Priority {
  return PRIORITIES.find((p) => p === scopes.priority) ?? "normal";
}

export function requestPriority(key: Priority, serviceTier: unknown): Priority {
  // "default" and "flex" ask for a cheaper tier; everything else keeps the key's.
  const cap: Priority =
    serviceTier === "flex"
      ? "low"
      : serviceTier === "default"
        ? "normal"
        : "high";
  return PRIORITIES.indexOf(key) >= PRIORITIES.indexOf(cap) ? key : cap;
}
