// [fork] W27: the API Keys page views. Every key is in exactly one.
import type { ApiKeyView } from "./api";
import { expiryState } from "./keyExpiry";

export type KeyView = "active" | "inactive" | "archived";

export function keyView(
  key: Pick<ApiKeyView, "status" | "expiresAt" | "archivedAt">,
  nowSeconds: number,
): KeyView {
  if (key.archivedAt !== null) return "archived";
  if (
    key.status !== "active" ||
    expiryState(key.expiresAt, nowSeconds) === "expired"
  ) {
    return "inactive";
  }
  return "active";
}

/** Splits keys by view, keeping their order. */
export function groupKeysByView(
  keys: ApiKeyView[],
  nowSeconds: number,
): Record<KeyView, ApiKeyView[]> {
  const groups: Record<KeyView, ApiKeyView[]> = {
    active: [],
    inactive: [],
    archived: [],
  };
  for (const key of keys) groups[keyView(key, nowSeconds)].push(key);
  return groups;
}
