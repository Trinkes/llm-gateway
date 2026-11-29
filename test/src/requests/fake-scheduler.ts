// [fork] W31: a REQUEST_SCHEDULER for route tests, where the test decides how
// each `acquire` ends.
import { expect, vi } from "vitest";
import type { AcquireCall, AcquireResult } from "~/src/queue/types";

type Acquire = (call: AcquireCall) => Promise<AcquireResult>;

export function fakeScheduler(acquire: Acquire = async () => "granted") {
  let markAsked!: () => void;
  /** Resolves at the first `acquire`, however long the route takes to get there. */
  const asked = new Promise<void>((resolve) => {
    markAsked = resolve;
  });
  const rpcs = {
    acquire: vi.fn<Acquire>((call) => {
      markAsked();
      return acquire(call);
    }),
    renew: vi.fn<(id: string) => Promise<void>>(async () => {}),
    release: vi.fn<(id: string) => Promise<void>>(async () => {}),
    leave: vi.fn<(id: string) => Promise<void>>(async () => {}),
    abandon: vi.fn<(id: string) => Promise<void>>(async () => {}),
  };
  const namespace = { idFromName: (name: string) => name, get: () => rpcs };
  return {
    ...rpcs,
    asked,
    namespace,
    /** Each RPC that gives a place back was called this often. */
    expectEndings: (expected: Partial<Record<Ending, number>>) =>
      expect({
        release: rpcs.release.mock.calls.length,
        abandon: rpcs.abandon.mock.calls.length,
        leave: rpcs.leave.mock.calls.length,
      }).toEqual({ release: 0, abandon: 0, leave: 0, ...expected }),
  };
}

type Ending = "release" | "abandon" | "leave";

/** An `acquire` that is never granted: each poll ends as `waiting`. */
export const alwaysWaiting: Acquire = (call) => answerAfter(call.waitMs);

/** An `acquire` answered after `ms`. */
export function answerAfter(
  ms: number,
  result: AcquireResult = "waiting",
): Promise<AcquireResult> {
  return new Promise((resolve) => setTimeout(() => resolve(result), ms));
}

/** The error a refused client gets. */
export const REFUSED = {
  full: {
    message: "The queue is full. Please retry later.",
    type: "server_error",
    param: null,
    code: "queue_full",
  },
  timeout: {
    message: "Waited too long in the queue. Please retry later.",
    type: "server_error",
    param: null,
    code: "queue_timeout",
  },
};
