// [fork] W24: calls the gateway has sent upstream and not yet answered, for
// the Live page's "In flight" card. Every route registers its call when it
// starts (request-logger.ts `startAttempt`) and the request row that ends it
// removes it again, both in the org's MetricsBuffer DO.
import { kindInfo, type KindUnit } from "../metrics/request-kinds";

/** One call as the MetricsBuffer stores it. */
export interface InFlightCall {
  id: string;
  provider: string;
  model: string;
  /** Request kind (`request_metrics.method`). */
  kind: string;
  /** What the call does when the kind alone does not say (e.g. "Image edit"). */
  label: string;
  /** The API key's name at the start; null when not known. */
  keyName: string | null;
  /** Epoch ms. */
  startedAt: number;
}

export interface InFlightEntry extends InFlightCall {
  /** The kind's unit (request-kinds.ts), so the dashboard names no kind. */
  unit: KindUnit;
  /** `queued` only for kinds whose backend serves one call at a time. */
  state: "running" | "queued";
  /** 0 for the call being served; n for the n-th call waiting behind it. */
  position: number;
  elapsedMs: number;
}

/**
 * Kinds whose backend serves one call at a time (sd-cpp renders one image,
 * generation or edit, at a time), so every call after the first on the same
 * provider is waiting. Other backends run calls in parallel or report their
 * own queue (llama.cpp's `/health`, W11).
 */
export const SERIAL_KINDS: ReadonlySet<string> = new Set(["image"]);

/**
 * A call older than this is treated as lost (its Worker died before writing
 * the request row) and no longer shown. Above the image route's 600 s cap.
 */
export const IN_FLIGHT_MAX_AGE_MS = 15 * 60_000;

/** An ended call's tombstone is kept this long so a late start is ignored. */
export const IN_FLIGHT_TOMBSTONE_MS = 5 * 60_000;

/** Label of a call: the route's own, else its kind's (request-kinds.ts). */
export function inFlightLabel(kind: string, label?: string): string {
  return label ?? kindInfo(kind).label;
}

/**
 * Calls oldest first, with their running/queued state and elapsed time at
 * `nowMs`. Calls of a serial kind queue per provider in start order.
 */
export function inFlightEntries(
  calls: InFlightCall[],
  nowMs: number,
): InFlightEntry[] {
  const sorted = [...calls].sort(
    (a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id),
  );
  const ahead = new Map<string, number>();
  return sorted.map((call) => {
    let position = 0;
    if (SERIAL_KINDS.has(call.kind)) {
      position = ahead.get(call.provider) ?? 0;
      ahead.set(call.provider, position + 1);
    }
    return {
      ...call,
      unit: kindInfo(call.kind).unit,
      state: position === 0 ? "running" : "queued",
      position,
      elapsedMs: Math.max(0, nowMs - call.startedAt),
    };
  });
}
