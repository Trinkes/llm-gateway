// [fork] W31: who goes first in a queue, and when an entry expires.
import { PRIORITIES, type Priority } from "./priority";
import type { QueueSettings } from "./settings";

const WAITER_EXPIRY_MS = 45_000;
const CLAIM_MS = 15_000;
const RENEWAL_EXPIRY_MS = 60_000;

/** All times in epoch ms. */
export interface StoredEntry {
  arrivedAt: number;
  /** A waiter's last poll start or end; a claimed place's last renewal. */
  lastSeen: number;
  grantedAt: number | null;
  claimedAt: number | null;
  abandonedAt: number | null;
}

/** One level up for every full `levelUpS` of waiting. */
export function effectivePriority(
  priority: Priority,
  arrivedAt: number,
  levelUpS: number,
  nowMs: number,
): Priority {
  const waitedMs = Math.max(0, nowMs - arrivedAt);
  const levelsUp = Math.floor(waitedMs / (levelUpS * 1000));
  return PRIORITIES[Math.max(0, PRIORITIES.indexOf(priority) - levelsUp)];
}

interface Waiter {
  id: string;
  priority: Priority;
  arrivedAt: number;
}

/** Sort order: level, then arrival, then id. */
export function compareWaiters(
  a: Waiter,
  b: Waiter,
  levelUpS: number,
  nowMs: number,
): number {
  const level = (w: Waiter) =>
    PRIORITIES.indexOf(
      effectivePriority(w.priority, w.arrivedAt, levelUpS, nowMs),
    );
  const byTime = level(a) - level(b) || a.arrivedAt - b.arrivedAt;
  if (byTime !== 0 || a.id === b.id) return byTime;
  return a.id < b.id ? -1 : 1;
}

/** The entry is gone from this time on. */
export function expiresAt(entry: StoredEntry, settings: QueueSettings): number {
  if (entry.grantedAt === null) return entry.lastSeen + WAITER_EXPIRY_MS;
  const holdEnds = entry.grantedAt + settings.holdS * 1000;
  // Before the claim check: the call may be sent before its first renewal.
  if (entry.abandonedAt !== null) return holdEnds;
  if (entry.claimedAt === null) return entry.grantedAt + CLAIM_MS;
  return Math.max(entry.lastSeen + RENEWAL_EXPIRY_MS, holdEnds);
}

/** A place kept only for its hold: nobody is known to use it any more. */
export function isHeld(entry: StoredEntry, nowMs: number): boolean {
  if (entry.abandonedAt !== null) return true;
  return (
    entry.claimedAt !== null && nowMs >= entry.lastSeen + RENEWAL_EXPIRY_MS
  );
}
