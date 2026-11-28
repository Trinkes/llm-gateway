import { describe, expect, it } from "vitest";
import {
  compareWaiters,
  effectivePriority,
  expiresAt,
  type StoredEntry,
} from "~/src/queue/order";
import type { Priority } from "~/src/queue/priority";
import { queueDefaults } from "~/src/queue/settings";

// [fork] W31
const LEVEL_UP_S = 120;

describe("effectivePriority", () => {
  it.each<[Priority, number, Priority]>([
    ["low", -1, "low"],
    ["low", 0, "low"],
    ["low", 119_999, "low"],
    ["low", 120_000, "normal"],
    ["low", 239_999, "normal"],
    ["low", 240_000, "high"],
    ["low", 3_600_000, "high"],
    ["normal", 119_999, "normal"],
    ["normal", 120_000, "high"],
    ["high", 0, "high"],
    ["high", 240_000, "high"],
  ])("%s after %i ms is %s", (priority, waitedMs, expected) => {
    expect(
      effectivePriority(priority, 1_000, LEVEL_UP_S, 1_000 + waitedMs),
    ).toBe(expected);
  });
});

describe("compareWaiters", () => {
  const waiter = (id: string, priority: Priority, arrivedAt: number) => ({
    id,
    priority,
    arrivedAt,
  });
  const order = (nowMs: number, ...waiters: ReturnType<typeof waiter>[]) =>
    waiters
      .sort((a, b) => compareWaiters(a, b, LEVEL_UP_S, nowMs))
      .map((w) => w.id);

  it("puts the higher level first, whatever the arrival", () => {
    expect(
      order(
        3,
        waiter("low", "low", 0),
        waiter("normal", "normal", 1),
        waiter("high", "high", 2),
      ),
    ).toEqual(["high", "normal", "low"]);
  });

  it("puts a low call that waited 240 s before a later high call", () => {
    const high = waiter("high", "high", 1);
    const low = waiter("low", "low", 0);
    expect(order(239_999, low, high)).toEqual(["high", "low"]);
    expect(order(240_000, high, low)).toEqual(["low", "high"]);
  });

  it("breaks ties by arrival, then id", () => {
    expect(
      order(
        10,
        waiter("a", "normal", 5),
        waiter("c", "normal", 4),
        waiter("b", "normal", 4),
      ),
    ).toEqual(["b", "c", "a"]);
    const same = waiter("a", "normal", 5);
    expect(compareWaiters(same, same, LEVEL_UP_S, 10)).toBe(0);
  });
});

describe("expiresAt", () => {
  const chat = { limit: 1, ...queueDefaults("chat") };
  const image = { limit: 1, ...queueDefaults("image") };
  const entry = (over: Partial<StoredEntry>): StoredEntry => ({
    arrivedAt: 0,
    lastSeen: 1_000,
    grantedAt: null,
    claimedAt: null,
    abandonedAt: null,
    ...over,
  });

  it("a waiter: 45 s after it was last seen", () => {
    expect(expiresAt(entry({}), image)).toBe(46_000);
  });

  it("granted, not claimed: 15 s after the grant", () => {
    expect(expiresAt(entry({ grantedAt: 2_000 }), image)).toBe(17_000);
  });

  it("abandoned: holdS after the grant", () => {
    const abandoned = {
      grantedAt: 2_000,
      lastSeen: 100_000,
      abandonedAt: 110_000,
    };
    const claimed = entry({ ...abandoned, claimedAt: 2_500 });
    expect(expiresAt(claimed, image)).toBe(182_000);
    expect(expiresAt(claimed, chat)).toBe(2_000);
    // Never claimed: the call may still have been sent.
    expect(expiresAt(entry(abandoned), image)).toBe(182_000);
  });

  it("renewals stopped: 60 s after the last one, or the hold if later", () => {
    const claimed = { grantedAt: 2_000, claimedAt: 2_500 };
    const early = entry({ ...claimed, lastSeen: 22_500 });
    const late = entry({ ...claimed, lastSeen: 162_500 });
    expect(expiresAt(early, image)).toBe(182_000);
    expect(expiresAt(late, image)).toBe(222_500);
    expect(expiresAt(early, chat)).toBe(82_500);
  });
});
