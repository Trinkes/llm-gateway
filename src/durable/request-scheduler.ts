// [fork] W31: hands out places to waiting calls, one object per organization.
// SQLite keeps entries and settings across restarts; memory holds only the
// open polls. No alarm: every RPC and every poll's end removes expired entries.
// Reading and then writing state never awaits, so calls cannot interleave.
import {
  compareWaiters,
  effectivePriority,
  expiresAt,
  isHeld,
} from "../queue/order";
import type { ConfiguredQueue } from "../queue/settings";
import type {
  AcquireCall,
  AcquireResult,
  SchedulerEntry,
  SchedulerState,
} from "../queue/types";
import {
  SchedulerStore,
  type SchedulerRow,
  type StoredQueue,
} from "./scheduler-store";
import { DurableObject } from "cloudflare:workers";

interface OpenPoll {
  resolve: (result: AcquireResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Waiters in the order they would be granted now. */
function sortedWaiters(queue: StoredQueue, nowMs: number): SchedulerRow[] {
  return queue.entries
    .filter((e) => e.grantedAt === null)
    .sort((a, b) => compareWaiters(a, b, queue.settings.levelUpS, nowMs));
}

function sortedPlaces(queue: StoredQueue): SchedulerRow[] {
  return queue.entries
    .filter((e) => e.grantedAt !== null)
    .sort((a, b) => a.grantedAt! - b.grantedAt! || (a.id < b.id ? -1 : 1));
}

export class RequestScheduler extends DurableObject<Env> {
  // Replaced by tests.
  now: () => number = Date.now;
  pollMs = 20_000;

  private readonly store: SchedulerStore;
  /** At most one per waiter, by call id. */
  private readonly polls = new Map<string, OpenPoll>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new SchedulerStore(ctx.storage.sql);
  }

  async acquire(call: AcquireCall): Promise<AcquireResult> {
    const now = this.now();
    this.removeExpired(now);
    this.store.saveSettings(call);
    this.removeExpired(now); // The new settings can end a hold.
    this.store.removeLost(call.id);
    const isNew = !this.store.has(call.id);
    if (isNew) this.store.addWaiter(call, now);
    else this.store.touchWaiter(call.id, now);

    const result = this.openPoll(call.id, call.waitMs);
    this.grantPlaces(now);

    const queue = this.store
      .queues()
      .find((q) => q.entries.some((e) => e.id === call.id))!;
    const waiters = sortedWaiters(queue, now);
    if (!waiters.some((e) => e.id === call.id)) {
      // Granted now or by an earlier poll.
      this.endPoll(call.id, "granted");
    } else if (isNew && waiters.length > queue.settings.maxWaiting) {
      this.store.remove(call.id);
      this.endPoll(call.id, "full");
    }
    return result;
  }

  /** Claims the place the first time, then keeps it alive. */
  renew(id: string): void {
    this.changeCall(id, (now) => this.store.renew(id, now));
  }

  /** The call is over, so its place is free. */
  release(id: string): void {
    this.changeCall(id, () => {
      this.store.remove(id);
      this.endPoll(id, "waiting");
    });
  }

  /** The call was never sent. A claimed place is kept: it may be running. */
  leave(id: string): void {
    this.changeCall(id, () => {
      this.store.removeUnused(id);
      this.endPoll(id, "waiting");
    });
  }

  /** The client left after the call was sent: keep the place for its hold. */
  abandon(id: string): void {
    this.changeCall(id, (now) => this.store.abandon(id, now));
  }

  configure(queue: ConfiguredQueue): void {
    this.change(() => this.store.saveSettings(queue));
  }

  state(): SchedulerState {
    const now = this.change(() => {});
    const state: SchedulerState = {
      queues: [],
      entries: [],
      lost: this.store.lost(now),
    };
    for (const queue of this.store.queues()) {
      const { binding, kind, settings } = queue;
      const places = sortedPlaces(queue);
      const waiters = sortedWaiters(queue, now);
      const held = places.filter((e) => isHeld(e, now)).length;
      state.queues.push({
        binding,
        kind,
        limit: settings.limit,
        running: places.length - held,
        waiting: waiters.length,
        held,
      });
      const toEntry = (
        row: SchedulerRow,
        entryState: SchedulerEntry["state"],
        position: number,
      ): SchedulerEntry => ({
        id: row.id,
        binding,
        kind,
        keyName: row.keyName,
        model: row.model,
        label: row.label,
        state: entryState,
        priority: row.priority,
        // A place keeps the level it was granted at.
        effectivePriority: effectivePriority(
          row.priority,
          row.arrivedAt,
          settings.levelUpS,
          row.grantedAt ?? now,
        ),
        position,
        arrivedAt: row.arrivedAt,
        grantedAt: row.grantedAt,
      });
      state.entries.push(
        ...places.map((e) =>
          toEntry(e, isHeld(e, now) ? "held" : "running", 0),
        ),
        ...waiters.map((e, i) => toEntry(e, "waiting", i + 1)),
      );
    }
    return state;
  }

  /** A change its own Worker asks for, so the call is not lost. */
  private changeCall(id: string, apply: (now: number) => void): void {
    this.change((now) => {
      this.store.removeLost(id);
      apply(now);
    });
  }

  /** Make a change, then reuse every place that is free; returns the time used. */
  private change(apply: (now: number) => void): number {
    const now = this.now();
    this.removeExpired(now);
    apply(now);
    this.removeExpired(now); // The change itself can expire entries.
    this.grantPlaces(now);
    return now;
  }

  private removeExpired(now: number): void {
    for (const { entries, settings } of this.store.queues()) {
      for (const entry of entries) {
        if (now < expiresAt(entry, settings)) continue;
        this.store.remove(entry.id);
        // The Worker of an abandoned call is there to record it.
        if (entry.abandonedAt === null) this.store.addLost(entry.id, now);
        this.endPoll(entry.id, "waiting");
      }
    }
  }

  /** Only a waiter with an open poll can be told, so only those get a place. */
  private grantPlaces(now: number): void {
    for (const queue of this.store.queues()) {
      const waiters = sortedWaiters(queue, now);
      const used = queue.entries.length - waiters.length;
      // More places can be used than a lowered limit allows.
      const free = Math.max(0, queue.settings.limit - used);
      const reachable = waiters.filter((e) => this.polls.has(e.id));
      for (const { id } of reachable.slice(0, free)) {
        this.store.grant(id, now);
        this.endPoll(id, "granted");
      }
    }
  }

  private openPoll(id: string, waitMs: number): Promise<AcquireResult> {
    this.endPoll(id, "waiting");
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.pollTimedOut(id),
        Math.min(waitMs, this.pollMs),
      );
      this.polls.set(id, { resolve, timer });
    });
  }

  /** Does nothing without an open poll. */
  private endPoll(id: string, result: AcquireResult): void {
    const poll = this.polls.get(id);
    if (!poll) return;
    clearTimeout(poll.timer);
    this.polls.delete(id);
    poll.resolve(result);
  }

  /** The poll is still open here, so it can get a place that just expired. */
  private pollTimedOut(id: string): void {
    try {
      // First, so a late timer cannot expire its own waiter.
      this.store.touchWaiter(id, this.now());
      this.change(() => {});
    } finally {
      this.endPoll(id, "waiting");
    }
  }
}
