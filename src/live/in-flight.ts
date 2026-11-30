// [fork] W24: calls the gateway has sent upstream and not yet answered, for
// the Live page's "In flight" card. Every route registers its call when it
// starts (request-logger.ts `startAttempt`) and the request row that ends it
// removes it again, both in the org's MetricsBuffer DO.
import { kindInfo, type KindUnit } from "../metrics/request-kinds";
import type { Priority } from "../queue/priority";
import type { SchedulerState } from "../queue/types";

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
  /** `queued` only while the gateway's scheduler holds the call back. */
  state: "running" | "queued";
  /** 0 unless queued; then the scheduler's 1-based place in the grant order. */
  position: number;
  /** [fork] W31: null for a call that is not in the scheduler. */
  priority: Priority | null;
  /** [fork] W31: the level waiting has raised it to; null like `priority`. */
  effectivePriority: Priority | null;
  elapsedMs: number;
}

/**
 * A call older than this is treated as lost (its Worker died before writing
 * the request row) and no longer shown. [fork] W31: an image can wait up to
 * 15 minutes in the gateway queue and then run for 10.
 */
export const IN_FLIGHT_MAX_AGE_MS = 30 * 60_000;

/** An ended call's tombstone is kept this long so a late start is ignored. */
export const IN_FLIGHT_TOMBSTONE_MS = 5 * 60_000;

/** Label of a call: the route's own, else its kind's (request-kinds.ts). */
export function inFlightLabel(kind: string, label?: string): string {
  return label ?? kindInfo(kind).label;
}

/**
 * Calls oldest first, with their state and elapsed time at `nowMs`. [fork]
 * W31: the scheduler's entries (joined by id) say which calls wait, in what
 * order, and at which priority. Without them every call is running. Calls the
 * scheduler has lost are left out: no request row may ever end them.
 */
export function inFlightEntries(
  calls: InFlightCall[],
  nowMs: number,
  scheduler: SchedulerState | null,
): InFlightEntry[] {
  const scheduled = new Map(scheduler?.entries.map((e) => [e.id, e]));
  const lost = new Set(scheduler?.lost);
  return calls
    .filter((call) => !lost.has(call.id))
    .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    .map((call) => {
      const s = scheduled.get(call.id);
      const waiting = s?.state === "waiting";
      return {
        ...call,
        unit: kindInfo(call.kind).unit,
        state: waiting ? "queued" : "running",
        position: waiting ? s.position : 0,
        priority: s?.priority ?? null,
        effectivePriority: s?.effectivePriority ?? null,
        elapsedMs: Math.max(0, nowMs - call.startedAt),
      };
    });
}
