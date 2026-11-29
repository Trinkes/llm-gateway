import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestScheduler } from "~/src/durable/request-scheduler";
import type { ChatAttempt } from "~/src/metrics/request-logger";
import { QueueRefusedError } from "~/src/queue/queue-refused-error";
import { QueuedCall, type QueuedCallInput } from "~/src/queue/queued-call";
import { queueDefaults, type ConfiguredQueue } from "~/src/queue/settings";
import type { AcquireCall, AcquireResult } from "~/src/queue/types";

// [fork] W31
const queue: ConfiguredQueue = {
  binding: "BOX",
  kind: "chat",
  revision: 7,
  input: { limit: 1 },
  settings: { limit: 1, ...queueDefaults("chat") },
};

const never = () => new Promise<never>(() => {});
const after = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/** A promise the test settles. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A REQUEST_SCHEDULER namespace whose stubs share these RPCs. */
function fakeScheduler() {
  const rpcs = {
    acquire: vi.fn<(call: AcquireCall) => Promise<AcquireResult>>(
      async () => "granted",
    ),
    renew: vi.fn<(id: string) => Promise<void>>(async () => {}),
    release: vi.fn<(id: string) => Promise<void>>(async () => {}),
    leave: vi.fn<(id: string) => Promise<void>>(async () => {}),
    abandon: vi.fn<(id: string) => Promise<void>>(async () => {}),
  };
  const namespace = {
    idFromName: vi.fn((name: string) => name),
    get: vi.fn(() => ({ ...rpcs })),
  };
  return { ...rpcs, namespace };
}

let scheduler: ReturnType<typeof fakeScheduler>;
let client: AbortController;
let background: Promise<unknown>[];
let logged: ReturnType<typeof vi.spyOn>;

function setup(
  overrides: Partial<QueuedCallInput> = {},
  binding: unknown = scheduler.namespace,
) {
  const attempt: ChatAttempt = {
    organizationId: "org",
    apiKeyId: "key",
    startedAt: Date.now(),
    provider: "p",
    model: "m",
    method: "chat",
    inFlightId: "call-1",
  };
  const call = new QueuedCall({
    env: { ...env, REQUEST_SCHEDULER: binding } as Env,
    ctx: { waitUntil: (promise) => void background.push(promise) },
    queue,
    attempt,
    priority: "low",
    keyName: "laptop",
    label: "Chat",
    waitLimitMs: 90_000,
    signal: client.signal,
    ...overrides,
  });
  return { call, attempt: overrides.attempt ?? attempt };
}

/** Record how a promise ends without leaving a rejection unhandled. */
function watch<T>(promise: Promise<T>) {
  const seen: { value?: T; error?: unknown; settled: boolean } = {
    settled: false,
  };
  promise.then(
    (value) => Object.assign(seen, { value, settled: true }),
    (error: unknown) => Object.assign(seen, { error, settled: true }),
  );
  return seen;
}

/** Let everything that needs no timer run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

/** How many times each RPC that gives a place back was called. */
const endings = () => ({
  release: scheduler.release.mock.calls.length,
  abandon: scheduler.abandon.mock.calls.length,
  leave: scheduler.leave.mock.calls.length,
});
const RELEASED = { release: 1, abandon: 0, leave: 0 };
const ABANDONED = { release: 0, abandon: 1, leave: 0 };
const LEFT = { release: 0, abandon: 0, leave: 1 };
const LEFT_TWICE = { release: 0, abandon: 0, leave: 2 };
const NOT_ENDED = { release: 0, abandon: 0, leave: 0 };

/** Nothing is polled or renewed any more, and no timer is left. */
async function expectQuiet() {
  expect(vi.getTimerCount()).toBe(0);
  const calls = [
    scheduler.acquire.mock.calls.length,
    scheduler.renew.mock.calls.length,
    endings(),
  ];
  await vi.advanceTimersByTimeAsync(120_000);
  expect([
    scheduler.acquire.mock.calls.length,
    scheduler.renew.mock.calls.length,
    endings(),
  ]).toEqual(calls);
}

beforeEach(() => {
  vi.useFakeTimers();
  scheduler = fakeScheduler();
  client = new AbortController();
  background = [];
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("QueuedCall without a queue", () => {
  it.each([
    ["", () => {}],
    [" even if the client has left", () => client.abort()],
  ])("sends once and makes no RPC%s", async (_, prepare) => {
    prepare();
    const { call, attempt } = setup({ queue: null });
    const order: string[] = [];
    void call.sent.then(() => order.push("sent"));
    const response = new Response("ok");
    const send = vi.fn(async () => {
      order.push("send");
      return response;
    });
    expect(await call.run(send)).toBe(response);
    call.release();
    call.abandon();
    client.abort();
    expect(order).toEqual(["sent", "send"]);
    expect(send).toHaveBeenCalledOnce();
    expect(attempt.queue).toBeUndefined();
    expect(scheduler.namespace.get).not.toHaveBeenCalled();
    expect(background).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes a rejection on unchanged", async () => {
    const error = new Error("network");
    const { call } = setup({ queue: null });
    await expect(call.run(() => Promise.reject(error))).rejects.toBe(error);
  });
});

describe("QueuedCall with a place", () => {
  it("waits, then sends once without waiting for the first renewal", async () => {
    scheduler.acquire
      .mockImplementationOnce((c) => after(c.waitMs, "waiting"))
      .mockImplementationOnce(() => after(5_000, "granted"));
    scheduler.renew.mockImplementation(never);
    const { call, attempt } = setup();
    const order: string[] = [];
    void call.sent.then(() => order.push("sent"));
    const send = vi.fn(async () => {
      order.push("send");
      return new Response("ok");
    });
    const result = watch(call.run(send));

    await vi.advanceTimersByTimeAsync(24_999);
    expect(order).toEqual([]);
    expect(scheduler.renew).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual(["sent", "send"]);
    expect(await result.value!.text()).toBe("ok");
    expect(send).toHaveBeenCalledOnce();
    expect(attempt.queue).toEqual({
      binding: "BOX",
      waitMs: 25_000,
      priority: "low",
      outcome: "granted",
    });

    const acquired = {
      id: "call-1",
      binding: "BOX",
      kind: "chat",
      priority: "low",
      keyName: "laptop",
      model: "m",
      label: "Chat",
      revision: 7,
      settings: queue.settings,
      waitMs: 20_000,
    };
    expect(scheduler.acquire.mock.calls).toEqual([[acquired], [acquired]]);
    expect(scheduler.namespace.idFromName).toHaveBeenCalledWith("org:org");
    expect(scheduler.renew).toHaveBeenCalledWith("call-1");
    expect(scheduler.release.mock.calls).toEqual([["call-1"]]);
    expect(logged).not.toHaveBeenCalled();
  });

  it("uses one new id for every RPC if the attempt has none", async () => {
    const attempt = { ...setup().attempt, inFlightId: undefined };
    scheduler.acquire.mockResolvedValueOnce("waiting");
    const { call } = setup({ attempt });
    await (await call.run(async () => new Response("ok"))).text();
    const ids = new Set([
      ...scheduler.acquire.mock.calls.map(([c]) => c.id),
      ...scheduler.renew.mock.calls.map(([id]) => id),
      ...scheduler.release.mock.calls.map(([id]) => id),
    ]);
    expect(scheduler.acquire).toHaveBeenCalledTimes(2);
    expect(scheduler.release).toHaveBeenCalledOnce();
    expect(ids.size).toBe(1);
    expect([...ids][0]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("is sent normally after one acquire error", async () => {
    scheduler.acquire.mockRejectedValueOnce(new Error("restarted"));
    const { call, attempt } = setup();
    await (await call.run(async () => new Response("ok"))).text();
    expect(attempt.queue!.outcome).toBe("granted");
    expect(scheduler.acquire.mock.calls.map(([c]) => c.id)).toEqual([
      "call-1",
      "call-1",
    ]);
    expect(scheduler.renew).toHaveBeenCalledOnce();
    expect(endings()).toEqual(RELEASED);
  });

  it("retries one error of every poll", async () => {
    scheduler.acquire
      .mockRejectedValueOnce(new Error("restarted"))
      .mockResolvedValueOnce("waiting")
      .mockRejectedValueOnce(new Error("restarted"));
    const { call, attempt } = setup();
    await call.run(async () => new Response("ok"));
    expect(attempt.queue!.outcome).toBe("granted");
  });
});

describe("QueuedCall with the real scheduler", () => {
  /** The real logic and SQLite, but on the fake clock and timers. */
  async function drive(run: (real: RequestScheduler) => Promise<void>) {
    vi.useRealTimers(); // Until inside the object.
    const ns = env.REQUEST_SCHEDULER;
    await runInDurableObject(
      ns.get(ns.newUniqueId()),
      async (real: RequestScheduler) => {
        vi.useFakeTimers();
        real.now = () => Date.now();
        client = new AbortController(); // Only usable where it was made.
        try {
          await run(real);
        } finally {
          // End open calls and polls before real timers come back.
          client.abort();
          await vi.advanceTimersByTimeAsync(real.pollMs);
          vi.useRealTimers();
        }
      },
    );
  }

  it("holds a place until the body ends, and the next call then gets it", () =>
    drive(async (real) => {
      const namespace = { idFromName: (name: string) => name, get: () => real };
      const start = (id: string) => {
        const attempt = { ...setup().attempt, inFlightId: id };
        const { call } = setup({ attempt }, namespace);
        return watch(call.run(async () => new Response(id)));
      };
      const states = () =>
        real.state().entries.map(({ id, state }) => [id, state]);

      const first = start("a");
      const second = start("b");
      await flush();
      expect(first.settled).toBe(true);
      expect(second.settled).toBe(false);
      expect(states()).toEqual([
        ["a", "running"],
        ["b", "waiting"],
      ]);

      expect(await first.value!.text()).toBe("a");
      await flush();
      expect(second.settled).toBe(true);
      expect(states()).toEqual([["b", "running"]]);

      expect(await second.value!.text()).toBe("b");
      await flush();
      expect(states()).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      expect(logged).not.toHaveBeenCalled();
    }));
});

describe("QueuedCall renewals", () => {
  const renewals = () => scheduler.renew.mock.calls.length;

  it("start at once and repeat every 20 s until the place is given back", async () => {
    const { call } = setup();
    void call.run(never);
    await flush();
    expect(renewals()).toBe(1);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(renewals()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(renewals()).toBe(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(renewals()).toBe(3);
    call.release();
    await expectQuiet();
  });

  it.each([
    ["fails", () => Promise.reject(new Error("down"))],
    ["hangs", never],
  ])(
    "retry the first one before the 15 s claim deadline if it %s",
    async (_, fail) => {
      scheduler.renew.mockImplementationOnce(fail);
      const { call } = setup();
      void call.run(never);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(renewals()).toBe(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(renewals()).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(renewals()).toBe(3);
      call.release();
      await expectQuiet();
    },
  );

  it("never reject the call when they fail, and are logged", async () => {
    scheduler.renew.mockRejectedValue(new Error("down"));
    const { call } = setup();
    const result = watch(call.run(() => after(45_000, new Response("ok"))));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await result.value!.text()).toBe("ok");
    expect(logged).toHaveBeenCalledTimes(renewals());
    expect(endings()).toEqual(RELEASED);
    await expectQuiet();
  });
});

describe("QueuedCall releases its place", () => {
  it("when the body ends, not when headers arrive", async () => {
    const { readable, writable } = new TransformStream<Uint8Array>();
    const writer = writable.getWriter();
    const { call } = setup();
    const response = await call.run(
      async () =>
        new Response(readable, {
          status: 201,
          statusText: "Made",
          headers: { "Content-Type": "text/event-stream", "X-Test": "1" },
        }),
    );
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Made");
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    expect(response.headers.get("X-Test")).toBe("1");

    const reader = response.body!.getReader();
    const first = new Uint8Array([1, 2]);
    void writer.write(first);
    expect((await reader.read()).value).toEqual(first);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(scheduler.renew).toHaveBeenCalledTimes(2);
    expect(endings()).toEqual(NOT_ENDED);

    void writer.close();
    expect((await reader.read()).done).toBe(true);
    expect(endings()).toEqual(RELEASED);
    call.abandon();
    client.abort();
    expect(endings()).toEqual(RELEASED);
    await expectQuiet();
  });

  it("without reading ahead of the client", async () => {
    const pull = vi.fn((controller: ReadableStreamDefaultController) =>
      controller.enqueue(new Uint8Array([1])),
    );
    const { call } = setup();
    const response = await call.run(
      async () =>
        new Response(new ReadableStream({ pull }, { highWaterMark: 0 })),
    );
    await flush();
    expect(pull).not.toHaveBeenCalled();
    const reader = response.body!.getReader();
    await reader.read();
    await flush();
    expect(pull).toHaveBeenCalledOnce();
    await reader.cancel();
  });

  it.each([
    ["an error status", () => new Response("busy", { status: 500 })],
    ["a 204", () => new Response(null, { status: 204 })],
    ["a 304", () => new Response(null, { status: 304 })],
    ["a reply without a body", () => new Response(null)],
  ])("at once for %s", async (_, reply) => {
    const upstream = reply();
    const { call } = setup();
    const response = await call.run(async () => upstream);
    expect(endings()).toEqual(RELEASED);
    expect(response.status).toBe(upstream.status);
    expect(await response.text()).toBe(upstream.status === 500 ? "busy" : "");
    expect(endings()).toEqual(RELEASED);
    await expectQuiet();
  });

  it.each([
    ["rejects", (error: Error) => () => Promise.reject(error)],
    [
      "throws",
      (error: Error) => () => {
        throw error;
      },
    ],
  ])("when send %s, and passes the error on", async (_, failWith) => {
    const error = new Error("network");
    const { call } = setup();
    await expect(call.run(failWith(error))).rejects.toBe(error);
    expect(endings()).toEqual(RELEASED);
    await expectQuiet();
  });

  it("when a 200 body fails partway through", async () => {
    const error = new Error("cut off");
    let chunks = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (chunks++ === 0) controller.enqueue(new Uint8Array([1]));
        else controller.error(error);
      },
    });
    const { call } = setup();
    const response = await call.run(async () => new Response(body));
    const reader = response.body!.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([1]));
    await expect(reader.read()).rejects.toBe(error);
    expect(endings()).toEqual(RELEASED);
    await expectQuiet();
  });

  it("when asked, even if the client leaves afterwards", async () => {
    const reply = deferred<Response>();
    const { call } = setup();
    const result = watch(call.run(() => reply.promise));
    await flush();
    call.release();
    client.abort();
    reply.reject(client.signal.reason);
    await flush();
    expect(result.error).toBe(client.signal.reason);
    expect(endings()).toEqual(RELEASED);
    await expectQuiet();
  });
});

describe("QueuedCall abandons its place", () => {
  it("when the body is cancelled, and cancels the upstream body", async () => {
    const cancel = vi.fn();
    const { call } = setup();
    const response = await call.run(
      async () => new Response(new ReadableStream({ cancel })),
    );
    // A read is open, so the upstream's end arrives after the cancel.
    const reader = response.body!.getReader();
    const read = watch(reader.read());
    await flush();
    await reader.cancel("gone");
    await flush();
    expect(read.settled).toBe(true);
    expect(cancel).toHaveBeenCalledWith("gone");
    expect(scheduler.abandon).toHaveBeenCalledWith("call-1");
    client.abort();
    call.release();
    expect(endings()).toEqual(ABANDONED);
    await expectQuiet();
  });

  it.each([
    [
      "rejects",
      (r: ReturnType<typeof deferred<Response>>) =>
        r.reject(new Error("aborted")),
    ],
    [
      "still answers",
      (r: ReturnType<typeof deferred<Response>>) =>
        r.resolve(new Response("ok")),
    ],
  ])(
    "when the client leaves after sending and send then %s",
    async (_, settle) => {
      const reply = deferred<Response>();
      const { call, attempt } = setup();
      const result = watch(call.run(() => reply.promise));
      await flush();
      client.abort();
      expect(endings()).toEqual(ABANDONED);
      settle(reply);
      await flush();
      expect(result.settled).toBe(true);
      expect(result.error).not.toBeInstanceOf(QueueRefusedError);
      await result.value?.text();
      expect(attempt.queue!.outcome).toBe("granted");
      expect(endings()).toEqual(ABANDONED);
      await expectQuiet();
    },
  );

  it("when the client leaves during the body, which then fails", async () => {
    const body = new ReadableStream({
      start(controller) {
        client.signal.addEventListener("abort", () =>
          controller.error(client.signal.reason),
        );
      },
    });
    const { call } = setup();
    const response = await call.run(async () => new Response(body));
    const read = watch(response.text());
    await flush();
    client.abort();
    await flush();
    expect(read.error).toBe(client.signal.reason);
    expect(endings()).toEqual(ABANDONED);
    await expectQuiet();
  });
});

describe("QueuedCall when the client leaves around the grant", () => {
  it.each(Array.from({ length: 12 }, (_, ticks) => [ticks]))(
    "is either refused or sent and abandoned (%i microtasks later)",
    async (ticks) => {
      const open = deferred<AcquireResult>();
      scheduler.acquire.mockReturnValue(open.promise);
      const { call, attempt } = setup();
      let sent = false;
      void call.sent.then(() => (sent = true));
      const reply = deferred<Response>();
      const send = vi.fn(() => reply.promise);
      const result = watch(call.run(send));
      await flush();

      open.resolve("granted");
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      const committed = attempt.queue !== undefined;
      client.abort();
      // `sent` settles with the outcome, so a route never sees them differ.
      await Promise.resolve();
      expect(sent).toBe(committed);

      await flush();
      if (committed) {
        reply.reject(new Error("aborted"));
        await flush();
        expect(send).toHaveBeenCalledOnce();
        expect(endings()).toEqual(ABANDONED);
      } else {
        expect(result.error).toMatchObject({ reason: "left" });
        expect(send).not.toHaveBeenCalled();
        expect(scheduler.leave).toHaveBeenCalled();
        expect(scheduler.abandon).not.toHaveBeenCalled();
      }
      expect(result.settled).toBe(true);
      expect(scheduler.release).not.toHaveBeenCalled();
      await expectQuiet();
    },
  );
});

describe("QueuedCall is refused", () => {
  const send = vi.fn(async () => new Response("ok"));
  beforeEach(() => void send.mockClear());

  function expectRefused(
    result: ReturnType<typeof watch>,
    reason: QueueRefusedError["reason"],
  ) {
    expect(result.error).toBeInstanceOf(QueueRefusedError);
    expect((result.error as QueueRefusedError).reason).toBe(reason);
    expect(send).not.toHaveBeenCalled();
    expect(scheduler.renew).not.toHaveBeenCalled();
  }

  it("at the wait limit, where the last poll stops", async () => {
    scheduler.acquire.mockImplementation((c) => after(c.waitMs, "waiting"));
    const { call, attempt } = setup();
    const sent = watch(call.sent);
    const result = watch(call.run(send));
    await vi.advanceTimersByTimeAsync(89_999);
    expect(result.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expectRefused(result, "timeout");
    expect(scheduler.acquire.mock.calls.map(([c]) => c.waitMs)).toEqual([
      20_000, 20_000, 20_000, 20_000, 10_000,
    ]);
    expect(scheduler.leave).toHaveBeenCalledWith("call-1");
    expect(endings().release + endings().abandon).toBe(0);
    expect(sent.settled).toBe(false);
    expect(attempt.queue).toEqual({
      binding: "BOX",
      waitMs: 90_000,
      priority: "low",
      outcome: "timeout",
    });
    await expectQuiet();
  });

  it("when the queue is full, without leaving or bypassing", async () => {
    scheduler.acquire.mockResolvedValue("full");
    const { call, attempt } = setup();
    const result = watch(call.run(send));
    await flush();
    expectRefused(result, "full");
    expect(attempt.queue).toMatchObject({ outcome: "full", waitMs: 0 });
    expect(scheduler.acquire).toHaveBeenCalledOnce();
    expect(endings()).toEqual(NOT_ENDED);
    await expectQuiet();
  });

  it.each<[string, (call: QueuedCall) => void]>([
    ["the client leaves", () => client.abort()],
    ["the route abandons the call", (call) => call.abandon()],
    ["the route releases the call", (call) => call.release()],
  ])("when %s while waiting", async (_, stop) => {
    scheduler.acquire.mockImplementation(never);
    const { call, attempt } = setup();
    const sent = watch(call.sent);
    const result = watch(call.run(send));
    await vi.advanceTimersByTimeAsync(3_000);
    stop(call);
    await flush();
    expectRefused(result, "left");
    expect(scheduler.leave).toHaveBeenCalledWith("call-1");
    expect(sent.settled).toBe(false);
    expect(attempt.queue).toMatchObject({ outcome: "left", waitMs: 3_000 });
    call.release();
    call.abandon();
    client.abort();
    expect(endings()).toEqual(LEFT);
    await expectQuiet();
  });

  it("without any RPC when the client left before run", async () => {
    client.abort();
    const { call, attempt } = setup();
    const result = watch(call.run(send));
    await flush();
    expectRefused(result, "left");
    expect(attempt.queue).toMatchObject({ outcome: "left", waitMs: 0 });
    expect(scheduler.namespace.get).not.toHaveBeenCalled();
    await expectQuiet();
  });

  it.each<[string, AcquireResult, object]>([
    ["leaves again after a late grant", "granted", LEFT_TWICE],
    ["leaves again after a late wait", "waiting", LEFT_TWICE],
    ["does not after a late full", "full", LEFT],
  ])("and %s", async (_, late, expected) => {
    const open = deferred<AcquireResult>();
    scheduler.acquire.mockReturnValue(open.promise);
    const { call } = setup();
    const result = watch(call.run(send));
    await flush();
    client.abort();
    await flush();
    expectRefused(result, "left");
    expect(endings()).toEqual(LEFT);
    open.resolve(late);
    await Promise.all(background);
    expectRefused(result, "left");
    expect(endings()).toEqual(expected);
    await expectQuiet();
  });

  it("and leaves again after a grant that arrives past the limit", async () => {
    const open = deferred<AcquireResult>();
    scheduler.acquire.mockReturnValue(open.promise);
    const { call } = setup({ waitLimitMs: 10_000 });
    const result = watch(call.run(send));
    await vi.advanceTimersByTimeAsync(10_000);
    expectRefused(result, "timeout");
    expect(endings()).toEqual(LEFT);
    open.resolve("granted");
    await Promise.all(background);
    expect(endings()).toEqual(LEFT_TWICE);
    await expectQuiet();
  });

  it("and handles a late acquire error", async () => {
    const open = deferred<AcquireResult>();
    scheduler.acquire.mockReturnValue(open.promise);
    const { call } = setup();
    void watch(call.run(send));
    await flush();
    client.abort();
    await flush();
    open.reject(new Error("down"));
    // The background work waits for the open acquire and does not reject.
    await Promise.all(background);
    expect(scheduler.acquire).toHaveBeenCalledOnce();
    expect(endings()).toEqual(LEFT);
  });

  // The acquire settles first, then the other thing happens before the helper
  // can act on it.
  it.each<[string, (open: ReturnType<typeof deferred<AcquireResult>>) => void]>(
    [
      ["grant", (open) => open.resolve("granted")],
      ["full", (open) => open.resolve("full")],
      ["error", (open) => open.reject(new Error("down"))],
    ],
  )("as left, then timeout, over an acquire's %s", async (_, settle) => {
    for (const [reason, leaves] of [
      ["left", true],
      ["timeout", false],
    ] as const) {
      scheduler.leave.mockClear();
      const open = deferred<AcquireResult>();
      scheduler.acquire.mockReturnValueOnce(open.promise);
      const { call, attempt } = setup({ waitLimitMs: 10_000 });
      const result = watch(call.run(send));
      await flush();
      settle(open);
      // Past the limit before its timer could run.
      vi.setSystemTime(Date.now() + 10_000);
      if (leaves) client.abort();
      await flush();
      expectRefused(result, reason);
      expect(attempt.queue!.outcome).toBe(reason);
      expect(scheduler.leave).toHaveBeenCalled();
      expect(scheduler.release).not.toHaveBeenCalled();
      expect(scheduler.abandon).not.toHaveBeenCalled();
      client = new AbortController();
    }
    await expectQuiet();
  });

  it("at a limit equal to the 25 s RPC timeout, even if its timer is early", async () => {
    scheduler.acquire.mockImplementation(never);
    const { call } = setup({ waitLimitMs: 25_000 });
    const result = watch(call.run(send));
    await flush();
    vi.setSystemTime(Date.now() - 5);
    await vi.advanceTimersByTimeAsync(25_000);
    expectRefused(result, "timeout");
    expect(endings()).toEqual(LEFT);
  });

  it("at the limit when a retry hangs", async () => {
    scheduler.acquire
      .mockImplementationOnce(async () => {
        await after(9_000, null);
        throw new Error("down");
      })
      .mockImplementationOnce(never);
    const { call } = setup({ waitLimitMs: 10_000 });
    const result = watch(call.run(send));
    await vi.advanceTimersByTimeAsync(10_000);
    expectRefused(result, "timeout");
    expect(scheduler.acquire.mock.calls.map(([c]) => c.waitMs)).toEqual([
      10_000, 1_000,
    ]);
  });
});

describe("QueuedCall bypasses the queue", () => {
  async function expectBypassed(
    { call, attempt }: ReturnType<typeof setup>,
    waitMs: number,
  ) {
    const reply = deferred<Response>();
    const send = vi.fn(() => reply.promise);
    const result = watch(call.run(send));
    await vi.advanceTimersByTimeAsync(waitMs);
    expect(send).toHaveBeenCalledOnce();
    expect(attempt.queue).toEqual({
      binding: "BOX",
      waitMs,
      priority: "low",
      outcome: "bypassed",
    });
    expect(logged).toHaveBeenCalled();
    const before = endings();
    call.abandon();
    client.abort();
    const upstream = new Response("ok");
    reply.resolve(upstream);
    await flush();
    expect(result.value).toBe(upstream);
    expect(await upstream.text()).toBe("ok");
    call.release();
    expect(endings()).toEqual(before);
    expect(scheduler.renew).not.toHaveBeenCalled();
    await expectQuiet();
  }

  it("after two acquire errors, the second on a new stub", async () => {
    scheduler.acquire.mockRejectedValue(new Error("down"));
    await expectBypassed(setup(), 0);
    expect(scheduler.acquire.mock.calls.map(([c]) => c.id)).toEqual([
      "call-1",
      "call-1",
    ]);
    const [first, second] = scheduler.acquire.mock.contexts;
    expect(second).not.toBe(first);
    expect(endings()).toEqual(LEFT);
  });

  it("when no stub can be made", async () => {
    scheduler.namespace.get.mockImplementation(() => {
      throw new Error("broken");
    });
    await expectBypassed(setup(), 0);
  });

  it("without the binding, and makes no RPC", async () => {
    await expectBypassed(setup({}, null), 0);
    expect(endings()).toEqual(NOT_ENDED);
    expect(logged).toHaveBeenCalledOnce();
  });

  it("after 25 s without an answer, and leaves again if one arrives", async () => {
    const open = deferred<AcquireResult>();
    scheduler.acquire.mockReturnValue(open.promise);
    await expectBypassed(setup(), 25_000);
    expect(scheduler.acquire).toHaveBeenCalledOnce();
    expect(endings()).toEqual(LEFT);
    open.resolve("granted");
    await Promise.all(background);
    expect(endings()).toEqual(LEFT_TWICE);
    await expectQuiet();
  });
});

describe("QueuedCall when giving the place back goes wrong", () => {
  const broken = [
    ["fails", () => Promise.reject(new Error("down")), 1],
    ["hangs", never, 0],
  ] as const;

  it.each(broken)(
    "returns the reply unchanged if release %s",
    async (_, fail, logs) => {
      scheduler.release.mockImplementation(fail);
      const { call } = setup();
      const response = await call.run(async () => new Response("ok"));
      expect(await response.text()).toBe("ok");
      await flush();
      expect(logged).toHaveBeenCalledTimes(logs);
      expect(endings()).toEqual(RELEASED);
    },
  );

  it.each(broken)(
    "still refuses the call if leave %s",
    async (_, fail, logs) => {
      scheduler.acquire.mockImplementation(never);
      scheduler.leave.mockImplementation(fail);
      const { call } = setup();
      const result = watch(call.run(never));
      await flush();
      client.abort();
      await flush();
      expect(result.error).toMatchObject({ reason: "left" });
      expect(logged).toHaveBeenCalledTimes(logs);
      expect(endings()).toEqual(LEFT);
    },
  );

  it.each(broken)(
    "still cancels the body if abandon %s",
    async (_, fail, logs) => {
      scheduler.abandon.mockImplementation(fail);
      const cancel = vi.fn();
      const { call } = setup();
      const response = await call.run(
        async () => new Response(new ReadableStream({ cancel })),
      );
      await response.body!.cancel("gone");
      await flush();
      expect(cancel).toHaveBeenCalledWith("gone");
      expect(logged).toHaveBeenCalledTimes(logs);
      expect(endings()).toEqual(ABANDONED);
    },
  );
});

describe("QueueRefusedError", () => {
  it.each([
    ["full", 503, "The queue is full. Please retry later.", "queue_full", "30"],
    [
      "timeout",
      503,
      "Waited too long in the queue. Please retry later.",
      "queue_timeout",
      "30",
    ],
    [
      "left",
      499,
      "Client left while waiting in the queue",
      "client_closed_request",
      null,
    ],
  ] as const)(
    "describes %s",
    async (reason, status, message, code, retryAfter) => {
      const error = new QueueRefusedError(reason);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe("QueueRefusedError");
      expect(error).toMatchObject({ reason, status, message });
      const body = {
        error: { message, type: "server_error", param: null, code },
      };
      expect(error.toBody()).toEqual(body);
      const response = error.toResponse();
      expect(response.status).toBe(status);
      expect(response.headers.get("Retry-After")).toBe(retryAfter);
      expect(response.headers.get("Content-Type")).toContain(
        "application/json",
      );
      expect(await response.json()).toEqual(body);
    },
  );
});
