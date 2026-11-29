// [fork] W31: an API key's priority in the gateway queue, as edited in the key
// forms. Normal is the default, so it is never stored.
import type { Priority } from "./api";

export const PRIORITY_OPTIONS: { value: Priority; label: string }[] = [
  { value: "high", label: "High" },
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
];

export function keyPriority(scopes: { priority?: unknown }): Priority {
  const known = PRIORITY_OPTIONS.find((o) => o.value === scopes.priority);
  return known?.value ?? "normal";
}

/** Scopes with `priority` replaced, or removed for Normal. */
export function applyKeyPriority(
  scopes: Record<string, unknown>,
  priority: Priority,
): Record<string, unknown> {
  const rest = { ...scopes };
  delete rest.priority;
  return priority === "normal" ? rest : { ...rest, priority };
}
