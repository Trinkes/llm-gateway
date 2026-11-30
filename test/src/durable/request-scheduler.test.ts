// [fork] W31: hands out places to waiting calls, one object per organization.
import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { RequestScheduler } from "~/src/durable/request-scheduler";
import { IN_FLIGHT_MAX_AGE_MS } from "~/src/live/in-flight";
import { queueDefaults, type ConfiguredQueue } from "~/src/queue/settings";
import type { AcquireCall, AcquireResult } from "~/src/queue/types";

const START = 1_000_000;
const POLL_MS = 1_000;

type Settings = AcquireCall["settings"];
type CallOptions = Partial<Omit<AcquireCall, "settings">> & {
  settings?: Partial<Settings>;
};

function call(id: string, options: CallOptions = {}): AcquireCall {
  const kind = options.kind ?? "chat";
  return {
    id,
    binding: "BOX",
    priority: "normal",
    keyName: "key",
    model: "model",
    label: "label",
    revision: 1,
    waitMs: 20_000,
    ...options,
    kind,
    settings: { limit: 1, ...queueDefaults(kind), ...options.settings },
  };
}

function configured(
  revision: number,
  settings: Partial<Settings>,
  kind = "chat",
): ConfiguredQueue {
  const all = { limit: 1, ...queueDefaults(kind), ...settings };
  return { binding: "BOX", kind, revision, input: all, settings: all };
}

/** Drives one scheduler with a fake clock and fake poll timers. */
class Harness {
  now = START;
  readonly results = new Map<string, AcquireResult[]>();

  constructor(readonly scheduler: RequestScheduler) {
    scheduler.now = () => this.now;
    scheduler.pollMs = POLL_MS;
  }

  /** Start a poll; its result lands in `results` when it ends. */
  async poll(id: string, options?: CallOptions): Promise<void> {
    void this.scheduler.acquire(call(id, options)).then((result) => {
      this.results.set(id, [...(this.results.get(id) ?? []), result]);
    });
    await this.flush();
  }

  /** Let the ended polls' promises settle. */
  async flush(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
  }

  /** End every open poll whose time is up; the fake clock does not move. */
  async endPolls(): Promise<void> {
    await vi.advanceTimersByTimeAsync(POLL_MS);
  }

  last(id: string): AcquireResult | undefined {
    return this.results.get(id)?.at(-1);
  }

  entry(id: string) {
    return this.scheduler.state().entries.find((e) => e.id === id);
  }

  ids(): string[] {
    return this.scheduler.state().entries.map((e) => e.id);
  }
}

function newStub() {
  return env.REQUEST_SCHEDULER.get(env.REQUEST_SCHEDULER.newUniqueId());
}

async function drive(
  run: (h: Harness) => Promise<void>,
  stub = newStub(),
): Promise<void> {
  await runInDurableObject(stub, async (scheduler: RequestScheduler) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await run(new Harness(scheduler));
    } finally {
      // End what the test left open before real timers come back.
      await vi.advanceTimersByTimeAsync(POLL_MS);
      vi.useRealTimers();
    }
  });
}

describe("granting", () => {
  it("grants up to the limit, then in priority order", () =>
    drive(async (h) => {
      await h.poll("first");
      expect(h.last("first")).toBe("granted");
      h.scheduler.renew("first");
      await h.poll("low", { priority: "low" });
      await h.poll("normal", { priority: "normal" });
      await h.poll("high", { priority: "high" });
      expect(h.results.size).toBe(1);

      let running = "first";
      for (const next of ["high", "normal", "low"]) {
        h.scheduler.release(running);
        await h.flush();
        expect(h.last(next)).toBe("granted");
        expect(h.scheduler.state().queues[0].running).toBe(1);
        running = next;
      }
      h.scheduler.release("low");
      expect(h.scheduler.state()).toEqual({
        queues: [],
        entries: [],
        lost: [],
      });
    }));

  it("fills every place of a larger limit", () =>
    drive(async (h) => {
      for (const id of ["a", "b", "c"]) {
        await h.poll(id, { settings: { limit: 2 } });
      }
      expect(h.last("a")).toBe("granted");
      expect(h.last("b")).toBe("granted");
      expect(h.last("c")).toBeUndefined();
    }));

  it("does not grant a place to a waiter without an open poll", () =>
    drive(async (h) => {
      await h.poll("running");
      await h.poll("closed", { priority: "high" });
      await h.endPolls();
      await h.poll("open", { priority: "low" });
      h.scheduler.release("running");
      await h.flush();
      expect(h.last("closed")).toBe("waiting");
      expect(h.last("open")).toBe("granted");
    }));

  it("keeps kinds and bindings apart", () =>
    drive(async (h) => {
      await h.poll("image", { kind: "image" });
      await h.poll("image-2", { kind: "image" });
      await h.poll("chat", { kind: "chat" });
      await h.poll("other", { kind: "image", binding: "OTHER" });
      expect(h.last("image")).toBe("granted");
      expect(h.last("image-2")).toBeUndefined();
      expect(h.last("chat")).toBe("granted");
      expect(h.last("other")).toBe("granted");
      h.scheduler.release("chat");
      await h.flush();
      expect(h.last("image-2")).toBeUndefined();
      expect(h.scheduler.state().queues).toHaveLength(2);
    }));
});

describe("acquire", () => {
  it("can be repeated", () =>
    drive(async (h) => {
      await h.poll("running");
      h.scheduler.renew("running");
      await h.poll("waiter");
      h.now += 5_000;
      await h.poll("waiter");
      expect(h.results.get("waiter")).toEqual(["waiting"]);
      expect(vi.getTimerCount()).toBe(1);
      expect(h.entry("waiter")).toMatchObject({
        arrivedAt: START,
        state: "waiting",
      });

      h.scheduler.release("running");
      await h.flush();
      await h.poll("waiter");
      expect(h.results.get("waiter")).toEqual([
        "waiting",
        "granted",
        "granted",
      ]);
      expect(h.entry("waiter")).toMatchObject({
        arrivedAt: START,
        grantedAt: START + 5_000,
        state: "running",
      });
      expect(h.scheduler.state().entries).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    }));

  it("waits for waitMs, but never longer than pollMs", () =>
    drive(async (h) => {
      await h.poll("running");
      await h.poll("short", { waitMs: 10 });
      await h.poll("long");
      await vi.advanceTimersByTimeAsync(9);
      expect(h.last("short")).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(h.last("short")).toBe("waiting");
      await vi.advanceTimersByTimeAsync(POLL_MS - 11);
      expect(h.last("long")).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(h.last("long")).toBe("waiting");
    }));

  it("leaves no timer after an early end", () =>
    drive(async (h) => {
      await h.poll("running", { settings: { maxWaiting: 1 } });
      expect(vi.getTimerCount()).toBe(0);
      await h.poll("granted", { settings: { maxWaiting: 1 } });
      expect(vi.getTimerCount()).toBe(1);
      await h.poll("full", { settings: { maxWaiting: 1 } });
      expect(vi.getTimerCount()).toBe(1);
      h.scheduler.release("running");
      expect(vi.getTimerCount()).toBe(0);
      await h.poll("left");
      h.scheduler.leave("left");
      expect(vi.getTimerCount()).toBe(0);
      await h.flush();
      expect(h.last("left")).toBe("waiting");
    }));

  it("returns full without keeping the call", () =>
    drive(async (h) => {
      const settings = { maxWaiting: 1 };
      await h.poll("running", { settings });
      await h.poll("waiter", { settings });
      await h.poll("refused", { settings, priority: "high" });
      expect(h.last("refused")).toBe("full");
      expect(h.ids()).toEqual(["running", "waiter"]);

      // The waiter's poll ends; its place in the queue still counts.
      await h.endPolls();
      await h.poll("refused-again", { settings });
      expect(h.last("refused-again")).toBe("full");

      h.scheduler.release("running");
      await h.poll("lucky", { settings });
      expect(h.last("lucky")).toBe("granted");
      expect(h.ids()).toEqual(["lucky", "waiter"]);
    }));

  it("never returns full to a call it already has", () =>
    drive(async (h) => {
      await h.poll("running", { settings: { maxWaiting: 2 } });
      await h.poll("a", { settings: { maxWaiting: 2 } });
      await h.poll("b", { settings: { maxWaiting: 2 } });
      const lower = { revision: 2, settings: { maxWaiting: 1 } };
      await h.poll("a", lower);
      await h.poll("b", lower);
      await h.poll("running", lower);
      await h.poll("new", lower);
      await h.endPolls();
      expect(h.results.get("a")).toEqual(["waiting", "waiting"]);
      expect(h.results.get("b")).toEqual(["waiting", "waiting"]);
      expect(h.last("running")).toBe("granted");
      expect(h.last("new")).toBe("full");
    }));
});

describe("applies newer settings only", () => {
  it("a higher limit resolves an open waiter, an older poll changes nothing", () =>
    drive(async (h) => {
      await h.poll("a");
      await h.poll("b");
      h.scheduler.configure(configured(5, { limit: 2 }));
      await h.flush();
      expect(h.last("b")).toBe("granted");

      await h.poll("c", { revision: 4, settings: { limit: 9 } });
      h.scheduler.configure(configured(4, { limit: 9 }));
      await h.flush();
      expect(h.last("c")).toBeUndefined();
      expect(h.scheduler.state().queues[0]).toMatchObject({
        limit: 2,
        running: 2,
        waiting: 1,
      });

      // The same revision is applied; a new call brings it as well.
      h.scheduler.configure(configured(5, { limit: 3 }));
      await h.flush();
      expect(h.last("c")).toBe("granted");
      await h.poll("d");
      await h.poll("e", { revision: 6, settings: { limit: 5 } });
      expect(h.last("d")).toBe("granted");
      expect(h.last("e")).toBe("granted");
    }));

  it("an older call is limited by the newer maxWaiting", () =>
    drive(async (h) => {
      h.scheduler.configure(configured(5, { maxWaiting: 1 }));
      await h.poll("running");
      await h.poll("waiter");
      await h.poll("old", { revision: 4, settings: { maxWaiting: 100 } });
      expect(h.last("old")).toBe("full");
    }));

  it("a lower limit frees nothing and applies as calls finish", () =>
    drive(async (h) => {
      h.scheduler.configure(configured(1, { limit: 3 }));
      // More waiters than places above the new limit.
      for (const id of ["a", "b", "c", "d", "e", "f", "g"]) {
        await h.poll(id, { settings: { limit: 3 } });
      }
      h.scheduler.configure(configured(2, { limit: 1 }));
      expect(h.scheduler.state().queues[0]).toMatchObject({
        limit: 1,
        running: 3,
        waiting: 4,
      });
      h.scheduler.release("a");
      h.scheduler.release("b");
      await h.flush();
      expect(h.last("d")).toBeUndefined();
      h.scheduler.release("c");
      await h.flush();
      expect(h.last("d")).toBe("granted");
      expect(h.last("e")).toBeUndefined();
    }));

  it("a shorter levelUpS applies to current waiters", () =>
    drive(async (h) => {
      await h.poll("running");
      h.scheduler.renew("running");
      await h.poll("low", { priority: "low" });
      h.now += 20_000;
      await h.poll("high", { priority: "high" });
      expect(h.entry("low")).toMatchObject({
        position: 2,
        effectivePriority: "low",
      });
      h.scheduler.configure(configured(2, { levelUpS: 10 }));
      expect(h.entry("low")).toMatchObject({
        position: 1,
        effectivePriority: "high",
      });
      h.scheduler.release("running");
      await h.flush();
      expect(h.last("low")).toBe("granted");
      expect(h.last("high")).toBeUndefined();
    }));

  it.each(["configure", "acquire"])(
    "a shorter holdS from %s frees a held place",
    (how) =>
      drive(async (h) => {
        await h.poll("held", { kind: "image" });
        h.scheduler.abandon("held");
        await h.poll("waiter", { kind: "image" });
        h.now += 20_000;
        if (how === "configure") {
          h.scheduler.configure(configured(2, { holdS: 20 }, "image"));
        } else {
          await h.poll("later", {
            kind: "image",
            revision: 2,
            settings: { holdS: 20 },
          });
        }
        await h.flush();
        expect(h.last("waiter")).toBe("granted");
        expect(h.entry("held")).toBeUndefined();
      }),
  );

  it("a longer holdS does not bring back an expired place", () =>
    drive(async (h) => {
      await h.poll("held", { kind: "image", settings: { holdS: 10 } });
      h.scheduler.abandon("held");
      h.now += 10_000;
      h.scheduler.configure(configured(2, { holdS: 900 }, "image"));
      expect(h.ids()).toEqual([]);
    }));

  it("keeps a removed queue's last settings until a newer revision", () =>
    drive(async (h) => {
      // Removing a queue sends nothing; its waiters keep polling.
      await h.poll("a", { settings: { limit: 2 } });
      await h.poll("b", { settings: { limit: 2 } });
      await h.poll("waiter", { settings: { limit: 2 } });
      await h.endPolls();
      await h.poll("waiter", { settings: { limit: 2 } });
      expect(h.scheduler.state().queues[0].limit).toBe(2);
      h.scheduler.configure(configured(2, { limit: 3 }));
      await h.flush();
      expect(h.last("waiter")).toBe("granted");
      expect(h.scheduler.state().queues[0].limit).toBe(3);
    }));
});

describe("expires entries", () => {
  /** The entry is there 1 ms before `at` and gone at `at`. */
  function expectExpiry(h: Harness, id: string, at: number): void {
    h.now = at - 1;
    expect(h.ids()).toContain(id);
    h.now = at;
    expect(h.ids()).not.toContain(id);
  }

  it("a waiter 45 s after its poll started", () =>
    drive(async (h) => {
      await h.poll("running", { kind: "image" });
      h.scheduler.renew("running");
      await h.poll("waiter", { kind: "image" });
      h.now += 30_000;
      await h.poll("waiter", { kind: "image" });
      expectExpiry(h, "waiter", START + 75_000);
      await h.flush();
      expect(h.last("waiter")).toBe("waiting");
      expect(vi.getTimerCount()).toBe(0);
    }));

  it("a waiter 45 s after its poll ended", () =>
    drive(async (h) => {
      await h.poll("running", { kind: "image" });
      h.scheduler.renew("running");
      await h.poll("waiter", { kind: "image" });
      h.now += 20_000;
      await h.endPolls();
      expectExpiry(h, "waiter", START + 65_000);
    }));

  it("but not a waiter whose own poll ends late", () =>
    drive(async (h) => {
      await h.poll("running", { kind: "image" });
      h.scheduler.renew("running");
      await h.poll("waiter", { kind: "image" });
      h.now += 50_000;
      await h.endPolls();
      expect(h.last("waiter")).toBe("waiting");
      expect(h.entry("waiter")?.arrivedAt).toBe(START);
    }));

  it("a granted place that is not claimed after 15 s", () =>
    drive(async (h) => {
      await h.poll("a", { kind: "image" });
      h.now += 10_000;
      // Asking again is not a claim.
      await h.poll("a", { kind: "image" });
      expectExpiry(h, "a", START + 15_000);
    }));

  it("a claimed place 60 s after its last renewal", () =>
    drive(async (h) => {
      await h.poll("a");
      h.now += 14_999;
      h.scheduler.renew("a");
      h.now += 20_000;
      h.scheduler.renew("a");
      h.now += 20_000;
      // Only renewals count.
      await h.poll("a");
      expect(h.last("a")).toBe("granted");
      expectExpiry(h, "a", START + 34_999 + 60_000);
    }));

  it("an image place at the end of its hold when renewals stop early", () =>
    drive(async (h) => {
      await h.poll("a", { kind: "image" });
      h.scheduler.renew("a");
      expectExpiry(h, "a", START + 180_000);
    }));

  it("an image place 60 s after its last renewal when that is later", () =>
    drive(async (h) => {
      await h.poll("a", { kind: "image" });
      for (const at of [10, 60, 110, 150]) {
        h.now = START + at * 1_000;
        h.scheduler.renew("a");
      }
      expectExpiry(h, "a", START + 210_000);
    }));

  it("an abandoned place at the end of its hold", () =>
    drive(async (h) => {
      await h.poll("a", { kind: "image" });
      h.scheduler.renew("a");
      h.scheduler.abandon("a");
      expectExpiry(h, "a", START + 180_000);
    }));

  it("gives an expired place to the waiter whose poll ends", () =>
    drive(async (h) => {
      await h.poll("dead");
      await h.poll("waiter");
      h.now += 15_000;
      await h.flush();
      expect(h.last("waiter")).toBeUndefined();
      await h.endPolls();
      expect(h.results.get("waiter")).toEqual(["granted"]);
      expect(h.entry("dead")).toBeUndefined();
    }));

  it("gives an expired place to the best waiter when another's poll ends", () =>
    drive(async (h) => {
      await h.poll("dead");
      await h.poll("normal", { waitMs: 10 });
      await h.poll("high", { priority: "high" });
      h.now += 15_000;
      await vi.advanceTimersByTimeAsync(10);
      expect(h.last("normal")).toBe("waiting");
      expect(h.last("high")).toBe("granted");
    }));

  it.each(["renew", "release", "leave", "abandon"] as const)(
    "%s of an expired place does nothing, but its place is reused",
    (method) =>
      drive(async (h) => {
        await h.poll("dead");
        await h.poll("waiter");
        h.now += 15_000;
        h.scheduler[method]("dead");
        await h.flush();
        expect(h.last("waiter")).toBe("granted");
        expect(h.ids()).toEqual(["waiter"]);
      }),
  );
});

describe("lost calls", () => {
  function lost(h: Harness): string[] | undefined {
    return h.scheduler.state().lost;
  }

  it("a waiter that stopped polling", () =>
    drive(async (h) => {
      await h.poll("running");
      h.scheduler.renew("running");
      await h.poll("waiter");
      h.now += 44_999;
      h.scheduler.renew("running");
      expect(lost(h)).toEqual([]);
      h.now += 1;
      expect(lost(h)).toEqual(["waiter"]);
    }));

  it("a place that was never claimed", () =>
    drive(async (h) => {
      await h.poll("a");
      h.now += 15_000;
      expect(lost(h)).toEqual(["a"]);
    }));

  it("a claimed place whose renewals stopped", () =>
    drive(async (h) => {
      await h.poll("a");
      h.scheduler.renew("a");
      h.now += 60_000;
      expect(lost(h)).toEqual(["a"]);
    }));

  it.each(["release", "leave"] as const)("not after %s", (method) =>
    drive(async (h) => {
      await h.poll("a");
      h.scheduler[method]("a");
      h.now += 60_000;
      expect(lost(h)).toEqual([]);
    }),
  );

  it("not an abandoned place, whose Worker records the call", () =>
    drive(async (h) => {
      await h.poll("a", { kind: "image" });
      h.scheduler.renew("a");
      h.scheduler.abandon("a");
      h.now += 180_000;
      expect(h.ids()).toEqual([]);
      expect(lost(h)).toEqual([]);
    }));

  it("not a call that got full", () =>
    drive(async (h) => {
      await h.poll("a");
      await h.poll("b", { settings: { maxWaiting: 1 } });
      await h.poll("c", { settings: { maxWaiting: 1 } });
      await h.flush();
      expect(h.last("c")).toBe("full");
      expect(lost(h)).toEqual([]);
    }));

  it.each(["renew", "release", "leave", "abandon"] as const)(
    "until its Worker is heard from again (%s)",
    (method) =>
      drive(async (h) => {
        await h.poll("a");
        await h.poll("b", { kind: "image" });
        h.now += 15_000;
        expect(lost(h)).toEqual(["a", "b"]);
        h.scheduler[method]("a");
        expect(lost(h)).toEqual(["b"]);
      }),
  );

  it("not when the RPC that expires it comes from its own Worker", () =>
    drive(async (h) => {
      await h.poll("a");
      h.now += 15_000;
      h.scheduler.renew("a");
      expect(h.ids()).toEqual([]);
      expect(lost(h)).toEqual([]);
    }));

  it("until it asks for a place again", () =>
    drive(async (h) => {
      await h.poll("a");
      h.now += 15_000;
      expect(lost(h)).toEqual(["a"]);
      await h.poll("a");
      expect(h.ids()).toEqual(["a"]);
      expect(lost(h)).toEqual([]);
    }));

  it("not when its own poll is the RPC that expires it", () =>
    drive(async (h) => {
      await h.poll("a");
      h.now += 15_000;
      await h.poll("a"); // Nothing else has removed it yet.
      expect(h.entry("a")?.grantedAt).toBe(h.now);
      expect(lost(h)).toEqual([]);
    }));

  it("are deleted from storage once too old, when another is lost", async () => {
    const stub = newStub();
    await drive(async (h) => {
      await h.poll("old");
      h.now += 15_000;
      expect(lost(h)).toEqual(["old"]);
      h.now += IN_FLIGHT_MAX_AGE_MS;
      await h.poll("new");
      h.now += 15_000;
      expect(lost(h)).toEqual(["new"]);
    }, stub);
    await runInDurableObject(stub, (_: RequestScheduler, state) => {
      expect(state.storage.sql.exec("SELECT id FROM lost").toArray()).toEqual([
        { id: "new" },
      ]);
    });
  });

  it("for as long as the Live page could show it", () =>
    drive(async (h) => {
      await h.poll("a");
      h.now += 15_000;
      expect(lost(h)).toEqual(["a"]);
      h.now += IN_FLIGHT_MAX_AGE_MS;
      expect(lost(h)).toEqual(["a"]);
      h.now += 1;
      expect(lost(h)).toEqual([]);
    }));

  it("also after a restart", async () => {
    const stub = newStub();
    await drive(async (h) => {
      await h.poll("a");
      h.now += 15_000;
      expect(lost(h)).toEqual(["a"]);
    }, stub);
    await evictDurableObject(stub);
    await drive(async (h) => {
      h.now += 20_000;
      expect(lost(h)).toEqual(["a"]);
    }, stub);
  });
});

describe("abandon", () => {
  it("frees a chat place at once", () =>
    drive(async (h) => {
      await h.poll("a");
      h.scheduler.renew("a");
      await h.poll("waiter");
      h.scheduler.abandon("a");
      await h.flush();
      expect(h.last("waiter")).toBe("granted");
      expect(h.ids()).toEqual(["waiter"]);
    }));

  it.each([true, false])(
    "holds an image place until 180 s after its grant (claimed: %s)",
    (claimed) =>
      drive(async (h) => {
        await h.poll("a", { kind: "image" });
        h.now += 10_000;
        if (claimed) h.scheduler.renew("a");
        h.scheduler.abandon("a");
        await h.poll("waiter", { kind: "image" });
        h.now += 5_000;
        // Neither a late claim, a late leave nor a second abandon changes it.
        h.scheduler.renew("a");
        h.scheduler.leave("a");
        h.scheduler.abandon("a");
        expect(h.entry("a")).toMatchObject({
          state: "held",
          position: 0,
          grantedAt: START,
        });
        expect(h.scheduler.state().queues[0]).toMatchObject({
          running: 0,
          held: 1,
          waiting: 1,
        });
        await h.flush();
        expect(h.last("waiter")).toBeUndefined();

        for (let at = 40_000; at < 180_000; at += 40_000) {
          h.now = START + at;
          await h.poll("waiter", { kind: "image" });
        }
        h.now = START + 179_999;
        expect(h.entry("a")?.state).toBe("held");
        h.now += 1;
        h.scheduler.renew("a");
        await h.flush();
        expect(h.last("waiter")).toBe("granted");
        expect(h.ids()).toEqual(["waiter"]);
      }),
  );

  it("frees the place at once when the hold has passed", () =>
    drive(async (h) => {
      await h.poll("a", { kind: "image", settings: { holdS: 30 } });
      h.scheduler.renew("a");
      h.now += 30_000;
      expect(h.entry("a")?.state).toBe("running");
      h.scheduler.abandon("a");
      expect(h.ids()).toEqual([]);
    }));
});

describe("other states", () => {
  it("unknown ids: every method does nothing", () =>
    drive(async (h) => {
      await h.poll("a");
      const before = h.scheduler.state();
      for (const method of ["renew", "release", "leave", "abandon"] as const) {
        h.scheduler[method]("unknown");
      }
      expect(h.scheduler.state()).toEqual(before);
    }));

  it("renew and abandon do nothing for a waiter", () =>
    drive(async (h) => {
      await h.poll("running");
      h.scheduler.renew("running");
      await h.poll("waiter");
      h.now += 44_000;
      h.scheduler.renew("waiter");
      h.scheduler.abandon("waiter");
      expect(h.entry("waiter")?.state).toBe("waiting");
      h.now += 1_000;
      expect(h.ids()).toEqual(["running"]);
    }));

  it("leave frees a place that was never claimed, but not a claimed one", () =>
    drive(async (h) => {
      await h.poll("a");
      await h.poll("b");
      h.scheduler.leave("a");
      await h.flush();
      expect(h.last("b")).toBe("granted");
      h.scheduler.renew("b");
      h.scheduler.leave("b");
      expect(h.ids()).toEqual(["b"]);
    }));

  it("release frees a held place", () =>
    drive(async (h) => {
      await h.poll("a", { kind: "image" });
      h.scheduler.abandon("a");
      h.scheduler.release("a");
      expect(h.ids()).toEqual([]);
    }));
});

describe("state", () => {
  it("lists places, then waiters in the order they would be granted", () =>
    drive(async (h) => {
      await h.poll("running", { keyName: null });
      h.scheduler.renew("running");
      await h.poll("low", { priority: "low" });
      for (const at of [40_000, 80_000]) {
        h.now = START + at;
        h.scheduler.renew("running");
        await h.poll("low", { priority: "low" });
      }
      h.now = START + 119_999;
      h.scheduler.renew("running");
      await h.poll("normal");
      await h.poll("high", { priority: "high" });
      expect(h.ids()).toEqual(["running", "high", "normal", "low"]);

      h.now += 1;
      const state = h.scheduler.state();
      expect(state.queues).toEqual([
        {
          binding: "BOX",
          kind: "chat",
          limit: 1,
          running: 1,
          waiting: 3,
          held: 0,
        },
      ]);
      expect(
        state.entries.map((e) => [
          e.id,
          e.state,
          e.position,
          e.effectivePriority,
        ]),
      ).toEqual([
        ["running", "running", 0, "normal"],
        ["high", "waiting", 1, "high"],
        ["low", "waiting", 2, "normal"],
        ["normal", "waiting", 3, "normal"],
      ]);
      expect(state.entries[0]).toEqual({
        id: "running",
        binding: "BOX",
        kind: "chat",
        keyName: null,
        model: "model",
        label: "label",
        state: "running",
        priority: "normal",
        effectivePriority: "normal",
        position: 0,
        arrivedAt: START,
        grantedAt: START,
      });

      for (const [done, next] of [
        ["running", "high"],
        ["high", "low"],
        ["low", "normal"],
      ]) {
        h.scheduler.release(done);
        await h.flush();
        expect(h.last(next)).toBe("granted");
      }
    }));

  it("keeps the level a place was granted at", () =>
    drive(async (h) => {
      await h.poll("a", { priority: "low", kind: "image" });
      h.scheduler.renew("a");
      h.now += 170_000;
      expect(h.entry("a")?.effectivePriority).toBe("low");
    }));

  it("shows a place whose renewals stopped 60 s ago as held", () =>
    drive(async (h) => {
      await h.poll("a", { kind: "image" });
      h.scheduler.renew("a");
      h.now += 59_999;
      expect(h.entry("a")?.state).toBe("running");
      h.now += 1;
      expect(h.entry("a")?.state).toBe("held");
      expect(h.scheduler.state().queues[0]).toMatchObject({
        running: 0,
        held: 1,
      });
      // A late renewal makes it run again.
      h.scheduler.renew("a");
      expect(h.entry("a")?.state).toBe("running");
      h.now = START + 180_000;
      expect(h.scheduler.state()).toEqual({
        queues: [],
        entries: [],
        lost: ["a"],
      });
    }));
});

describe("storage", () => {
  it("survives a restart", async () => {
    const stub = newStub();
    let before: unknown;
    let first: RequestScheduler | undefined;
    await drive(async (h) => {
      first = h.scheduler;
      await h.poll("running", { revision: 5, settings: { limit: 1 } });
      h.scheduler.renew("running");
      h.now += 1_000;
      await h.poll("waiter", { priority: "low", keyName: null });
      before = h.scheduler.state();
    }, stub);

    await evictDurableObject(stub);

    await drive(async (h) => {
      expect(h.scheduler).not.toBe(first);
      h.now = START + 1_000;
      expect(h.scheduler.state()).toEqual(before);

      h.now += 10_000;
      await h.poll("waiter", { revision: 4, settings: { limit: 9 } });
      expect(h.last("waiter")).toBeUndefined();
      expect(h.scheduler.state().queues[0].limit).toBe(1);
      expect(h.entry("waiter")?.arrivedAt).toBe(START + 1_000);

      h.scheduler.release("running");
      await h.flush();
      expect(h.last("waiter")).toBe("granted");
    }, stub);
  });

  it("handles a release while an acquire is open over RPC", async () => {
    const stub = newStub();
    expect(await stub.acquire(call("a"))).toBe("granted");
    const pending = stub.acquire(call("b"));
    // The same stub delivers calls in order, so "b" is waiting by now.
    expect((await stub.state()).queues[0].waiting).toBe(1);
    await stub.release("a");
    expect(await pending).toBe("granted");
  });
});
