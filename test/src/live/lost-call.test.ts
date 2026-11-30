// [fork] W31: a queued call whose Worker stops without a word (the client left
// before the reply started) has no request row to take it off the Live page.
import { env, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { metricsBufferName } from "~/src/durable/metrics-buffer";
import type { RequestScheduler } from "~/src/durable/request-scheduler";
import { inFlightEntries } from "~/src/live/in-flight";
import { recordChatRequest, startAttempt } from "~/src/metrics/request-logger";
import { QueuedCall } from "~/src/queue/queued-call";
import { queueDefaults } from "~/src/queue/settings";
import type { AcquireCall } from "~/src/queue/types";

it("leaves the Live page when the scheduler gives up on it", async () => {
  const buffer = env.METRICS_BUFFER.get(env.METRICS_BUFFER.newUniqueId());
  const scheduler = env.REQUEST_SCHEDULER.get(
    env.REQUEST_SCHEDULER.newUniqueId(),
  );
  const startedAt = Date.now();
  for (const id of ["running", "dead"]) {
    await buffer.startCall({
      id,
      provider: "box",
      model: "model",
      kind: "chat",
      label: "Chat",
      keyName: "key",
      startedAt,
    });
  }

  // Nothing ends either call here, so one read is enough.
  const { inFlight } = await buffer.liveState("org", [], 0, 1);

  await runInDurableObject(scheduler, async (s: RequestScheduler) => {
    let now = startedAt;
    s.now = () => now;
    s.pollMs = 1;
    const acquire = (id: string) =>
      s.acquire({
        id,
        binding: "BOX",
        kind: "chat",
        priority: "normal",
        keyName: "key",
        model: "model",
        label: "Chat",
        revision: 1,
        settings: { limit: 1, ...queueDefaults("chat") },
        waitMs: 1,
      });
    const live = () =>
      inFlightEntries(inFlight, now, s.state()).map((e) => [e.id, e.state]);

    expect(await acquire("running")).toBe("granted");
    s.renew("running");
    expect(await acquire("dead")).toBe("waiting"); // Its only poll.
    expect(live()).toEqual([
      ["dead", "queued"],
      ["running", "running"],
    ]);

    now += 44_999;
    s.renew("running");
    expect(live()).toContainEqual(["dead", "queued"]);
    now += 1;
    expect(live()).toEqual([["running", "running"]]);
  });
});

it("keeps a bypassed call that is still running until it is recorded", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const organizationId = `org-${crypto.randomUUID()}`;
  const buffer = env.METRICS_BUFFER.get(
    env.METRICS_BUFFER.idFromName(metricsBufferName(organizationId)),
  );
  const scheduler = env.REQUEST_SCHEDULER.get(
    env.REQUEST_SCHEDULER.newUniqueId(),
  );
  // The scheduler saves the call, but every reply and the `leave` are lost.
  const testEnv = {
    ...env,
    REQUEST_SCHEDULER: {
      idFromName: (name: string) => name,
      get: () => ({
        acquire: async (call: AcquireCall) => {
          await scheduler.acquire(call);
          throw new Error("reply lost");
        },
        leave: async () => {
          throw new Error("down");
        },
      }),
    },
  } as unknown as Env;
  const background: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => void background.push(promise),
  };
  const attempt = startAttempt(testEnv, ctx, {
    organizationId,
    apiKeyId: null,
    provider: "box",
    model: "model",
    method: "chat",
    apiKeyName: "laptop",
  });
  const firstId = attempt.inFlightId!;
  let answer!: (response: Response) => void;
  const upstream = new Promise<Response>((resolve) => (answer = resolve));
  const call = new QueuedCall({
    env: testEnv,
    ctx,
    queue: {
      binding: "BOX",
      kind: "chat",
      revision: 1,
      input: { limit: 1 },
      settings: { limit: 1, ...queueDefaults("chat") },
    },
    attempt,
    priority: "normal",
    keyName: "laptop",
    label: "Chat",
    waitLimitMs: 90_000,
    signal: new AbortController().signal,
  });
  const reply = call.run(() => upstream);
  await call.sent;
  await Promise.all(background);
  expect(attempt.queue?.outcome).toBe("bypassed");

  const state = await runInDurableObject(scheduler, (s: RequestScheduler) => {
    const now = Date.now() + 60_000;
    s.now = () => now;
    return s.state();
  });
  expect(state.lost).toEqual([firstId]);
  const live = async () => {
    const { inFlight } = await buffer.liveState(organizationId, [], 0, 1);
    return inFlightEntries(inFlight, Date.now(), state);
  };
  expect(await live()).toMatchObject([
    {
      provider: "box",
      model: "model",
      kind: "chat",
      label: "Chat",
      keyName: "laptop",
      startedAt: attempt.startedAt,
      state: "running",
    },
  ]);

  answer(new Response("ok"));
  expect(await (await reply).text()).toBe("ok");
  await recordChatRequest(testEnv, attempt, { statusCode: 200 });
  expect(await live()).toEqual([]);
  logged.mockRestore();
});
