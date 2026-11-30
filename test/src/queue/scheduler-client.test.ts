import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureQueue,
  readSchedulerState,
  schedulerStub,
} from "~/src/queue/scheduler-client";
import { queueDefaults, type ConfiguredQueue } from "~/src/queue/settings";

// [fork] W31
const queue: ConfiguredQueue = {
  binding: "BOX",
  kind: "chat",
  revision: 1,
  input: { limit: 2 },
  settings: { limit: 2, ...queueDefaults("chat") },
};

function envWith(binding: unknown): Env {
  return { ...env, REQUEST_SCHEDULER: binding } as Env;
}

/** A namespace whose stubs answer every RPC with `answer`. */
function fakeNamespace(answer: () => Promise<unknown>) {
  return {
    idFromName: (name: string) => name,
    get: () => ({ state: answer, configure: answer }),
  };
}

const failing = () => fakeNamespace(() => Promise.reject(new Error("down")));
const hung = () => fakeNamespace(() => new Promise(() => {}));

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("schedulerStub", () => {
  it("uses one object per organization and a new stub every time", () => {
    const a = schedulerStub(env, "org_a")!;
    const again = schedulerStub(env, "org_a")!;
    expect(a.id.equals(env.REQUEST_SCHEDULER.idFromName("org:org_a"))).toBe(
      true,
    );
    expect(again.id.equals(a.id)).toBe(true);
    expect(again).not.toBe(a);
    expect(schedulerStub(env, "org_b")!.id.equals(a.id)).toBe(false);
  });

  it("is null without the binding", () => {
    expect(schedulerStub(envWith(undefined), "org_a")).toBeNull();
  });
});

describe("configureQueue and readSchedulerState", () => {
  it("reach the organization's scheduler", async () => {
    const org = crypto.randomUUID();
    expect(await readSchedulerState(env, org)).toEqual({
      queues: [],
      entries: [],
      lost: [],
    });
    await configureQueue(env, org, queue);
    const result = await schedulerStub(env, org)!.acquire({
      id: "call",
      binding: queue.binding,
      kind: queue.kind,
      priority: "normal",
      keyName: null,
      model: "m",
      label: "",
      revision: 0,
      settings: { ...queue.settings, limit: 1 },
      waitMs: 1_000,
    });
    expect(result).toBe("granted");
    const state = await readSchedulerState(env, org);
    expect(state!.queues).toEqual([
      {
        binding: "BOX",
        kind: "chat",
        limit: 2,
        running: 1,
        waiting: 0,
        held: 0,
      },
    ]);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe("readSchedulerState", () => {
  it("is null without the binding", async () => {
    expect(await readSchedulerState(envWith(undefined), "org")).toBeNull();
  });

  it("is null after an error, and leaves no timer", async () => {
    vi.useFakeTimers();
    expect(await readSchedulerState(envWith(failing()), "org")).toBeNull();
    expect(logged).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is null after 2 s without an answer", async () => {
    vi.useFakeTimers();
    const done = vi.fn();
    void readSchedulerState(envWith(hung()), "org").then(done);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith(null);
  });
});

describe("configureQueue", () => {
  it.each([
    ["a missing binding", () => undefined],
    ["an error", failing],
  ])("only logs %s", async (_, binding) => {
    await configureQueue(envWith(binding()), "org", queue);
    expect(logged).toHaveBeenCalledOnce();
  });

  it("logs and returns after 2 s without an answer", async () => {
    vi.useFakeTimers();
    const done = vi.fn();
    void configureQueue(envWith(hung()), "org", queue).then(done);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
  });
});
