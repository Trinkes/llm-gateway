// [fork] W1/W3/W31: chat completions with VPC providers.
import {
  alwaysWaiting,
  answerAfter,
  fakeScheduler,
  REFUSED,
} from "./fake-scheduler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getProviderConfig } from "~/src/llm/credential-store";
import type { DecryptedProviderConfig } from "~/src/llm/credential-store";
import * as googleVertex from "~/src/llm/google-vertex";
import { checkRateLimits } from "~/src/llm/rate-limit";
import { getCachedResponse, responseCacheKey } from "~/src/llm/response-cache";
import type * as RequestLogger from "~/src/metrics/request-logger";
import { recordChatRequest } from "~/src/metrics/request-logger";
import { chatCompletionsV2 } from "~/src/requests/chat_completions_v2";
import {
  ConsoleTraceCollector,
  setTraceCollector,
  type TraceEvent,
} from "~/src/tracing/collector";
import type { ApiKeyAuth } from "~/src/types";

const tenant = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));

vi.mock("~/src/db/tenant", () => ({
  TenantService: class {
    async getSettings() {
      return tenant.settings;
    }
  },
}));

vi.mock("~/src/llm/response-cache", () => ({
  getCachedResponse: vi.fn().mockResolvedValue(null),
  putCachedResponse: vi.fn().mockResolvedValue(undefined),
  responseCacheKey: vi.fn().mockResolvedValue("cache-key"),
}));

vi.mock("~/src/llm/credential-store", () => ({
  getProviderConfig: vi.fn(),
}));

vi.mock("~/src/llm/rate-limit", () => ({
  checkRateLimits: vi.fn().mockResolvedValue({ allowed: true }),
  settleTokenUsage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/src/metrics/request-logger", async (importOriginal) => ({
  ...(await importOriginal<typeof RequestLogger>()),
  recordChatRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/src/metrics/spend-guard", () => ({
  maybeDisableAfterSpend: vi.fn().mockResolvedValue(undefined),
}));

const mockGetProviderConfig = vi.mocked(getProviderConfig);

const apiKeyAuth = {
  keyId: "key_1",
  organizationId: "org_1",
  scopes: {},
} as unknown as ApiKeyAuth;

const localBox: DecryptedProviderConfig = {
  id: "pcfg_local",
  provider: "local-m5",
  name: "local-m5",
  enabled: true,
  keys: [],
  settings: {
    baseUrl: "http://127.0.0.1:11435",
    chatCompletionPath: "/v1/chat/completions",
    transport: "vpc",
    vpcBinding: "HALOGEN",
  },
  updatedAt: 1,
};

function completion(): Response {
  return new Response(
    JSON.stringify({
      id: "cmpl_1",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "hi" } }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

const pending: Promise<unknown>[] = [];

function chat(
  env: object,
  extra: Record<string, unknown> = {},
): Promise<Response> {
  return chatCompletionsV2({
    request: new Request("https://gw.test/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "local-m5/qwen-flash",
        messages: [{ role: "user", content: "hello" }],
        ...extra,
      }),
    }),
    env: env as Env,
    apiKeyAuth,
    ctx: { waitUntil: (p) => void pending.push(p) },
  });
}

describe("chatCompletionsV2 with a vpc provider", () => {
  const globalFetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", globalFetch);
    mockGetProviderConfig.mockResolvedValue(localBox);
    tenant.settings = {};
    pending.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the upstream call through the allowlisted binding", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(completion()) };

    const res = await chat({ VPC_BINDINGS: "HALOGEN:org_1", HALOGEN: binding });

    expect(res.status).toBe(200);
    expect(binding.fetch).toHaveBeenCalledTimes(1);
    expect(binding.fetch.mock.calls[0][0]).toBe(
      "http://127.0.0.1:11435/v1/chat/completions",
    );
    expect(globalFetch).not.toHaveBeenCalled();
  });

  // [fork] W18
  it("sends the upstream id for a model alias", async () => {
    mockGetProviderConfig.mockResolvedValue({
      ...localBox,
      settings: {
        ...localBox.settings,
        modelAliases: { "qwen-flash": "up-id" },
      },
    });
    const binding = { fetch: vi.fn().mockResolvedValue(completion()) };

    const res = await chat({ VPC_BINDINGS: "HALOGEN:org_1", HALOGEN: binding });

    expect(res.status).toBe(200);
    expect(JSON.parse(binding.fetch.mock.calls[0][1].body).model).toBe("up-id");
  });

  it("returns not_configured when the binding is not allowlisted", async () => {
    const binding = { fetch: vi.fn() };

    const res = await chat({ VPC_BINDINGS: "", HALOGEN: binding });
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("not_configured");
    expect(binding.fetch).not.toHaveBeenCalled();
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("returns not_configured when the binding belongs to another org", async () => {
    const binding = { fetch: vi.fn() };

    const res = await chat({
      VPC_BINDINGS: "HALOGEN:org_owner",
      HALOGEN: binding,
    });

    expect(res.status).toBe(400);
    expect(binding.fetch).not.toHaveBeenCalled();
  });
});

// [fork] W3: settings.injectBody shapes the outgoing request.
describe("chatCompletionsV2 injectBody", () => {
  const binding = { fetch: vi.fn() };
  const env = { VPC_BINDINGS: "HALOGEN:org_1", HALOGEN: binding };

  beforeEach(() => {
    vi.clearAllMocks();
    tenant.settings = {};
    mockGetProviderConfig.mockResolvedValue({
      ...localBox,
      settings: {
        ...localBox.settings,
        injectBody: {
          return_progress: true,
          stream_options: { include_usage: true },
        },
      },
    });
  });

  async function sentBody(extra: Record<string, unknown>) {
    binding.fetch.mockImplementation(async () =>
      extra.stream
        ? new Response("data: [DONE]\n\n", {
            headers: { "content-type": "text/event-stream" },
          })
        : completion(),
    );
    const res = await chat(env, extra);
    await res.text();
    return JSON.parse(binding.fetch.mock.calls[0][1].body as string);
  }

  it("injects fields into a non-streaming request without stream_options", async () => {
    const body = await sentBody({});
    expect(body.return_progress).toBe(true);
    expect(body.stream_options).toBeUndefined();
    expect(body.model).toBe("qwen-flash");
  });

  it("injects stream_options.include_usage into a streaming request", async () => {
    const body = await sentBody({ stream: true });
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  it("keeps the client's explicit values", async () => {
    const body = await sentBody({ return_progress: false });
    expect(body.return_progress).toBe(false);
  });
});

// [fork] W31
describe("chatCompletionsV2 with a queue", () => {
  type Scheduler = ReturnType<typeof fakeScheduler>;

  const KEEPALIVE = ": keepalive\n\n";
  const ROLE = 'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n';
  const HELLO = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n';
  const END =
    'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n' +
    "data: [DONE]\n\n";
  const LEFT_ROW = {
    statusCode: 499,
    errorMessage: "Client left while waiting in the queue",
  };

  const mockRecord = vi.mocked(recordChatRequest);
  const traces: TraceEvent[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    useProvider({ trace: true });
    tenant.settings = {
      "queue:HALOGEN:chat": {
        revision: 1,
        limit: 1,
        keepaliveWaitS: 40,
        plainWaitS: 7,
      },
    };
    traces.length = 0;
    setTraceCollector({ record: (event) => void traces.push(event) });
    pending.length = 0;
  });
  afterEach(() => {
    const timersLeft = vi.getTimerCount();
    setTraceCollector(new ConsoleTraceCollector());
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(timersLeft).toBe(0);
  });

  function useProvider(settings: Record<string, unknown>) {
    mockGetProviderConfig.mockResolvedValue({
      ...localBox,
      settings: { ...localBox.settings, ...settings },
    });
  }

  function start(
    scheduler: Scheduler,
    fetch: unknown,
    options: {
      body?: object;
      signal?: AbortSignal;
      timing?: { graceMs: number; keepaliveMs: number };
    } = {},
  ): Promise<Response> {
    return chatCompletionsV2({
      request: new Request("https://gw.test/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: "local-m5/qwen-flash",
          messages: [{ role: "user", content: "hello" }],
          ...options.body,
        }),
        signal: options.signal,
      }),
      env: {
        VPC_BINDINGS: "HALOGEN:org_1",
        HALOGEN: { fetch },
        REQUEST_SCHEDULER: scheduler.namespace,
      } as unknown as Env,
      apiKeyAuth: {
        ...apiKeyAuth,
        name: "laptop",
        scopes: { priority: "high" },
      } as unknown as ApiKeyAuth,
      ctx: { waitUntil: (p) => void pending.push(p) },
      timing: options.timing,
    });
  }

  const startStream = (
    scheduler: Scheduler,
    fetch: unknown,
    signal?: AbortSignal,
  ) => start(scheduler, fetch, { body: { stream: true }, signal });

  /** As `startStream`, up to the 200 that ends the grace period. */
  async function startSlow(scheduler: Scheduler, fetch: unknown) {
    const reply = startStream(scheduler, fetch);
    await scheduler.asked;
    await vi.advanceTimersByTimeAsync(15_000);
    return reply;
  }

  /** An upstream whose SSE reply the test writes. */
  function openUpstream() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start: (c) => void (controller = c),
      cancel,
    });
    return {
      response: new Response(body, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        },
      }),
      write: (text: string) =>
        controller.enqueue(new TextEncoder().encode(text)),
      end: () => controller.close(),
      fail: (error: Error) => controller.error(error),
      cancel,
    };
  }

  /** An upstream that only fails, when its signal aborts. */
  function hangingFetch() {
    return vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () =>
            reject(new Error("network gone")),
          );
        }),
    );
  }

  /** An upstream reply whose body cannot be read. */
  function brokenReply(status: number, onRead = () => {}) {
    return new Response(
      new ReadableStream(
        {
          pull: (controller) => {
            onRead();
            controller.error(new Error("reset"));
          },
        },
        { highWaterMark: 0 }, // Not read before the route does.
      ),
      { status },
    );
  }

  function sentBody(fetch: { mock: { calls: unknown[][] } }) {
    return JSON.parse((fetch.mock.calls[0][1] as RequestInit).body as string);
  }

  /** One row and one trace, and nothing still running. */
  async function expectOneRow(outcome: object) {
    await Promise.all(pending);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord.mock.calls[0][2]).toMatchObject(outcome);
    expect(traces).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  }

  describe("the response cache", () => {
    beforeEach(() => {
      tenant.settings.cache = { enabled: true };
    });

    it("answers a hit without queueing it", async () => {
      vi.mocked(getCachedResponse).mockResolvedValueOnce('{"cached":true}');
      const scheduler = fakeScheduler();
      const fetch = vi.fn();

      const res = await start(scheduler, fetch);

      expect(res.headers.get("X-Cache")).toBe("HIT");
      await expectOneRow({ statusCode: 200, cacheHit: 1 });
      expect(mockRecord.mock.calls[0][1].queue).toBeUndefined();
      expect(scheduler.acquire).not.toHaveBeenCalled();
      scheduler.expectEndings({});
      expect(fetch).not.toHaveBeenCalled();
    });

    it("queues a miss, under its in-flight id, label and key", async () => {
      const scheduler = fakeScheduler();
      const fetch = vi.fn(async () => completion());

      const res = await start(scheduler, fetch, {
        body: { service_tier: "flex" },
      });

      expect(await res.json()).toMatchObject({ id: "cmpl_1" });
      await expectOneRow({ statusCode: 200, usage: { input: 3, output: 1 } });
      const attempt = mockRecord.mock.calls[0][1];
      expect(attempt.queue).toEqual({
        binding: "HALOGEN",
        waitMs: 0,
        priority: "low",
        outcome: "granted",
      });
      expect(scheduler.acquire).toHaveBeenCalledTimes(1);
      expect(scheduler.acquire.mock.calls[0][0]).toMatchObject({
        id: attempt.inFlightId,
        binding: "HALOGEN",
        kind: "chat",
        keyName: "laptop",
        model: "qwen-flash",
        label: "Chat",
      });
      scheduler.expectEndings({ release: 1 });
      // The key still covers the client's whole body.
      expect(vi.mocked(responseCacheKey).mock.calls[0][1]).toContain(
        '"service_tier":"flex"',
      );
    });
  });

  describe("service_tier", () => {
    const down = () => fakeScheduler(() => Promise.reject(new Error("down")));

    it.each([
      ["the client's", { service_tier: "flex" }, "low", fakeScheduler],
      ["the client's, if bypassed", { service_tier: "flex" }, "low", down],
      ["not injectBody's", {}, "high", fakeScheduler],
    ])(
      "sets the priority (%s) and is not sent",
      async (_, body, priority, makeScheduler) => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        useProvider({ injectBody: { service_tier: "default", top_k: 5 } });
        const scheduler = makeScheduler();
        const fetch = vi.fn(async () => completion());

        await start(scheduler, fetch, { body });

        expect(scheduler.acquire.mock.calls[0][0].priority).toBe(priority);
        expect(sentBody(fetch)).toEqual({
          model: "qwen-flash",
          messages: [{ role: "user", content: "hello" }],
          stream: false,
          top_k: 5,
        });
        await Promise.all(pending);
      },
    );

    it.each([
      ["the client's", { service_tier: "flex" }, "flex"],
      ["injectBody's", {}, "default"],
    ])("is sent without a queue: %s", async (_, body, sent) => {
      tenant.settings = { "queue:OTHER:chat": { revision: 1, limit: 1 } };
      useProvider({ injectBody: { service_tier: "default" } });
      const scheduler = fakeScheduler();
      const fetch = vi.fn(async () => completion());

      await start(scheduler, fetch, { body });

      expect(sentBody(fetch).service_tier).toBe(sent);
      expect(mockRecord.mock.calls[0][1].queue).toBeUndefined();
      expect(scheduler.acquire).not.toHaveBeenCalled();
      scheduler.expectEndings({});
    });
  });

  describe("makes no RPC for a public provider", () => {
    const scheduler = fakeScheduler();
    const fetch = vi.fn(async () => completion());
    const bindingFetch = vi.fn();

    beforeEach(() => vi.stubGlobal("fetch", fetch));
    afterEach(() => {
      vi.unstubAllGlobals();
      expect(sentBody(fetch).service_tier).toBe("flex");
      expect(bindingFetch).not.toHaveBeenCalled();
      expect(scheduler.acquire).not.toHaveBeenCalled();
    });

    it("with its transport set to public", async () => {
      useProvider({ transport: "public" });
      await start(scheduler, bindingFetch, { body: { service_tier: "flex" } });
    });

    it("with vpc settings that it ignores", async () => {
      vi.spyOn(googleVertex, "parseVertexConfig").mockReturnValue({
        settings: { projectId: "p", location: "global" },
      } as ReturnType<typeof googleVertex.parseVertexConfig>);
      vi.spyOn(googleVertex, "resolveVertexHeaders").mockResolvedValue({});
      mockGetProviderConfig.mockResolvedValue({
        ...localBox,
        provider: "google-vertex",
        keys: ["key"],
        settings: { ...localBox.settings, authMode: "service-account" },
      });

      await start(scheduler, bindingFetch, {
        body: { model: "google-vertex/gemini", service_tier: "flex" },
      });
    });
  });

  describe("the wait limit", () => {
    it("is plainWaitS for a call that is not streamed", async () => {
      const scheduler = fakeScheduler(alwaysWaiting);
      const fetch = vi.fn();
      const reply = start(scheduler, fetch);
      await scheduler.asked;
      await vi.advanceTimersByTimeAsync(6_999);
      expect(mockRecord).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      const res = await reply;
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("30");
      expect(await res.json()).toEqual({ error: REFUSED.timeout });
      expect(fetch).not.toHaveBeenCalled();
      await expectOneRow({
        statusCode: 503,
        errorMessage: REFUSED.timeout.message,
      });
      expect(traces[0].outboundResponse).toEqual({ error: REFUSED.timeout });
    });

    it("is keepaliveWaitS for a stream, and ends it with an error", async () => {
      const scheduler = fakeScheduler(alwaysWaiting);
      const fetch = vi.fn();

      const res = await startSlow(scheduler, fetch);
      const text = res.text();
      await vi.advanceTimersByTimeAsync(24_999);
      expect(mockRecord).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(res.status).toBe(200);
      // At 15, 25 and 35 s.
      expect(await text).toBe(
        KEEPALIVE.repeat(3) +
          `data: ${JSON.stringify({ error: REFUSED.timeout })}\n\n`,
      );
      expect(fetch).not.toHaveBeenCalled();
      await expectOneRow({
        statusCode: 503,
        errorMessage: REFUSED.timeout.message,
      });
      expect(mockRecord.mock.calls[0][1].queue).toMatchObject({
        waitMs: 40_000,
        outcome: "timeout",
      });
    });
  });

  it.each([false, true])(
    "is a real 503 if the queue is full (stream: %s)",
    async (stream) => {
      const fetch = vi.fn();
      const res = await start(
        fakeScheduler(async () => "full"),
        fetch,
        { body: { stream } },
      );

      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("30");
      expect(await res.json()).toEqual({ error: REFUSED.full });
      expect(fetch).not.toHaveBeenCalled();
      await expectOneRow({
        statusCode: 503,
        errorMessage: REFUSED.full.message,
      });
    },
  );

  it.each([
    ["a slow stream without a queue", true, {}],
    [
      "a slow queued call that is not streamed",
      false,
      { "queue:HALOGEN:chat": { revision: 1, limit: 1 } },
    ],
  ])("sends no early response for %s", async (_, stream, settings) => {
    tenant.settings = settings;
    let markSent!: () => void;
    const sent = new Promise<void>((resolve) => (markSent = resolve));
    let answer!: (response: Response) => void;
    let replied = false;
    const reply = start(
      fakeScheduler(),
      () => {
        markSent();
        return new Promise<Response>((resolve) => (answer = resolve));
      },
      { body: { stream } },
    );
    void reply.then(() => (replied = true));
    await sent;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(replied).toBe(false);

    answer(new Response("{}", { headers: { "cache-control": "no-store" } }));
    expect(await (await reply).text()).toBe("{}");
    await expectOneRow({ statusCode: 200 });
  });

  it("uses the grace and keepalive times it is given", async () => {
    const scheduler = fakeScheduler(() => answerAfter(6_000, "granted"));
    const reply = start(scheduler, async () => new Response(END), {
      body: { stream: true },
      timing: { graceMs: 1_000, keepaliveMs: 2_000 },
    });
    await scheduler.asked;
    await vi.advanceTimersByTimeAsync(1_000);
    const text = (await reply).text();
    await vi.advanceTimersByTimeAsync(5_000);

    // At 1, 3 and 5 s.
    expect(await text).toBe(KEEPALIVE.repeat(3) + END);
    await expectOneRow({ statusCode: 200 });
  });

  it("keeps the upstream's headers for a stream within the grace period", async () => {
    const scheduler = fakeScheduler(() => answerAfter(14_000, "granted"));
    const upstream = openUpstream();
    const reply = startStream(scheduler, async () => upstream.response);
    await scheduler.asked;
    await vi.advanceTimersByTimeAsync(14_000);

    const res = await reply;
    expect(res.headers.get("cache-control")).toBe("no-store");
    upstream.write(HELLO + END);
    const text = res.text();
    await vi.advanceTimersByTimeAsync(0);
    scheduler.expectEndings({}); // Until the body ends.
    upstream.end();
    expect(await text).toBe(HELLO + END);
    scheduler.expectEndings({ release: 1 });
    await expectOneRow({ statusCode: 200, usage: { input: 3, output: 1 } });
  });

  it("sends keepalives, then the stream, and records only the stream", async () => {
    const scheduler = fakeScheduler(() => answerAfter(18_000, "granted"));
    const upstream = openUpstream();
    const fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) =>
          setTimeout(() => resolve(upstream.response), 10_000),
        ),
    );

    const res = await startSlow(scheduler, fetch);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const text = res.text();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_001); // Headers at 28 s.
    upstream.write(ROLE);
    await vi.advanceTimersByTimeAsync(2_000);
    upstream.write(HELLO);
    await vi.advanceTimersByTimeAsync(5_000);
    upstream.write(END);
    upstream.end();

    // At 15 and 25 s.
    expect(await text).toBe(KEEPALIVE.repeat(2) + ROLE + HELLO + END);
    expect(fetch).toHaveBeenCalledTimes(1);
    scheduler.expectEndings({ release: 1 });
    await expectOneRow({
      statusCode: 200,
      usage: { input: 3, output: 1 },
      timings: { ttftMs: 30_000, decodeMs: 5_000 },
    });
    expect(mockRecord.mock.calls[0][1].queue?.waitMs).toBe(18_000);
    expect(traces[0].outboundResponse).toBe(ROLE + HELLO + END);
    expect(traces[0].upstreamResponse?.body).toBe(ROLE + HELLO + END);
  });

  describe("if the upstream fails", () => {
    const boom = async () => new Response("boom", { status: 500 });
    const down = () => Promise.reject(new Error("tunnel down"));

    it.each([false, true])(
      "passes its error on as today (stream: %s)",
      async (stream) => {
        const scheduler = fakeScheduler();
        const res = await start(scheduler, boom, { body: { stream } });

        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
          error: { message: "Upstream error (500): boom" },
        });
        scheduler.expectEndings({ release: 1 });
        await expectOneRow({ statusCode: 500 });
      },
    );

    it.each([false, true])(
      "rejects as today if it cannot be reached (stream: %s)",
      async (stream) => {
        const scheduler = fakeScheduler();

        await expect(
          start(scheduler, down, { body: { stream } }),
        ).rejects.toThrow("tunnel down");
        scheduler.expectEndings({ release: 1 });
        await expectOneRow({ statusCode: 500, errorMessage: "tunnel down" });
      },
    );

    it("after the 200 with an error reply, sends its error event", async () => {
      const scheduler = fakeScheduler(() => answerAfter(16_000, "granted"));
      const text = (await startSlow(scheduler, boom)).text();
      await vi.advanceTimersByTimeAsync(1_000);

      const error = {
        message: "Upstream error (500): boom",
        type: "invalid_request_error",
        param: null,
        code: "upstream_error",
      };
      expect(await text).toBe(
        KEEPALIVE + `data: ${JSON.stringify({ error })}\n\n`,
      );
      scheduler.expectEndings({ release: 1 });
      await expectOneRow({ statusCode: 500, errorMessage: error.message });
    });

    it.each([
      ["an Error", new Error("tunnel down")],
      ["another value", "tunnel down"],
    ])(
      "after the 200 by throwing %s, only tells the client that it failed",
      async (_, thrown) => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const scheduler = fakeScheduler(() => answerAfter(16_000, "granted"));
        const text = (
          await startSlow(scheduler, () => Promise.reject(thrown))
        ).text();
        await vi.advanceTimersByTimeAsync(1_000);

        const error = {
          message: "Upstream request failed",
          type: "upstream_error",
          param: null,
          code: "upstream_error",
        };
        const sent = await text;
        expect(sent).not.toContain("tunnel down");
        expect(sent).toBe(KEEPALIVE + `data: ${JSON.stringify({ error })}\n\n`);
        expect(logged.mock.calls).toEqual([[thrown]]);
        scheduler.expectEndings({ release: 1 });
        await expectOneRow({ statusCode: 500, errorMessage: "tunnel down" });
        expect(traces[0].upstreamResponse?.error).toBe("tunnel down");
      },
    );

    it("during a stream, fails it too", async () => {
      const scheduler = fakeScheduler();
      const upstream = openUpstream();
      const res = await startStream(scheduler, async () => upstream.response);
      const text = res.text();
      text.catch(() => {});
      upstream.write(HELLO);
      await vi.advanceTimersByTimeAsync(0);
      upstream.fail(new Error("reset"));

      await expect(text).rejects.toThrow("reset");
      scheduler.expectEndings({ release: 1 });
      await expectOneRow({ statusCode: 200, timings: { decodeMs: null } });
    });

    it.each([
      ["a reply", 200, 500, false],
      ["an error reply", 429, 429, false],
      ["an error reply to a stream", 429, 429, true],
    ])(
      "records %s that cannot be read",
      async (_, status, recorded, stream) => {
        const scheduler = fakeScheduler();

        await expect(
          start(scheduler, async () => brokenReply(status), {
            body: { stream },
          }),
        ).rejects.toThrow("reset");
        scheduler.expectEndings({ release: 1 });
        await expectOneRow({ statusCode: recorded, errorMessage: "reset" });
        expect(traces[0].upstreamResponse).toMatchObject({
          status,
          error: "reset",
        });
      },
    );

    it("adds no row for that without a queue, as before", async () => {
      tenant.settings = {};

      await expect(
        start(fakeScheduler(), async () => brokenReply(200)),
      ).rejects.toThrow("reset");
      expect(mockRecord).not.toHaveBeenCalled();
      expect(traces).toHaveLength(0);
    });
  });

  it("gives its place back after a stream without a body", async () => {
    const scheduler = fakeScheduler();
    const res = await startStream(scheduler, async () => new Response(null));

    expect(res.body).toBeNull();
    scheduler.expectEndings({ release: 1 });
    await expectOneRow({ statusCode: 200 });
  });

  describe("if the client leaves", () => {
    it("while waiting after the 200, never sends the call", async () => {
      const scheduler = fakeScheduler(alwaysWaiting);
      const fetch = vi.fn();

      const res = await startSlow(scheduler, fetch);
      await res.body!.cancel();
      await vi.advanceTimersByTimeAsync(0);
      expect(mockRecord).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5_000); // The open poll answers.

      await expectOneRow(LEFT_ROW);
      expect(mockRecord.mock.calls[0][1].queue?.outcome).toBe("left");
      expect(scheduler.acquire).toHaveBeenCalledTimes(1);
      scheduler.expectEndings({ leave: 2 }); // At once and after that poll.
      expect(fetch).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      "while waiting before any reply, never sends the call (stream: %s)",
      async (stream) => {
        const scheduler = fakeScheduler(alwaysWaiting);
        const fetch = vi.fn();
        const client = new AbortController();
        const reply = start(scheduler, fetch, {
          body: { stream },
          signal: client.signal,
        });
        await scheduler.asked;
        client.abort();

        expect((await reply).status).toBe(499);
        expect(fetch).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(20_000); // The open poll answers.
        await expectOneRow(LEFT_ROW);
      },
    );

    it("before the call is queued, never queues it", async () => {
      const scheduler = fakeScheduler();
      const fetch = vi.fn();
      const client = new AbortController();
      vi.mocked(checkRateLimits).mockImplementationOnce(async () => {
        client.abort();
        return { allowed: true };
      });

      const res = await startStream(scheduler, fetch, client.signal);

      expect(res.status).toBe(499);
      expect(scheduler.acquire).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      scheduler.expectEndings({});
      await expectOneRow(LEFT_ROW);
    });

    it("before the headers but after the 200, records a 499", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const scheduler = fakeScheduler();
      const fetch = hangingFetch();

      const res = await startSlow(scheduler, fetch);
      await res.body!.cancel();

      await expectOneRow({ statusCode: 499, errorMessage: "network gone" });
      expect(logged).not.toHaveBeenCalled(); // Its own abort is no failure.
      expect(fetch.mock.calls[0][1].signal!.aborted).toBe(true);
      scheduler.expectEndings({ abandon: 1 });
    });

    it.each([false, true])(
      "before the headers and any reply, records a 499 (stream: %s)",
      async (stream) => {
        const scheduler = fakeScheduler();
        const client = new AbortController();
        const hanging = hangingFetch();
        const fetch = (url: string, init: RequestInit) => {
          const reply = hanging(url, init);
          client.abort();
          return reply;
        };

        await expect(
          start(scheduler, fetch, {
            body: { stream },
            signal: client.signal,
          }),
        ).rejects.toThrow("network gone");
        await expectOneRow({ statusCode: 499 });
        scheduler.expectEndings({ abandon: 1 });
      },
    );

    it.each([false, true])(
      "without a queue, still aborts the upstream call (stream: %s)",
      async (stream) => {
        tenant.settings = {};
        const scheduler = fakeScheduler();
        const client = new AbortController();
        const abortedAtUpstream: (boolean | undefined)[] = [];
        const fetch = async (_url: string, init: RequestInit) => {
          abortedAtUpstream.push(init.signal?.aborted);
          client.abort();
          abortedAtUpstream.push(init.signal?.aborted);
          throw new Error("network gone");
        };

        await expect(
          start(scheduler, fetch, {
            body: { stream },
            signal: client.signal,
          }),
        ).rejects.toThrow("network gone");
        expect(abortedAtUpstream).toEqual([false, true]);
        expect(scheduler.acquire).not.toHaveBeenCalled();
      },
    );

    it("cancels a reply that still arrives after that", async () => {
      const scheduler = fakeScheduler();
      const upstream = openUpstream();
      const fetch = () =>
        new Promise<Response>((resolve) =>
          setTimeout(() => resolve(upstream.response), 20_000),
        );

      const res = await startSlow(scheduler, fetch);
      await res.body!.cancel();
      scheduler.expectEndings({ abandon: 1 });
      await vi.advanceTimersByTimeAsync(5_000);

      expect(upstream.cancel).toHaveBeenCalledTimes(1);
      await expectOneRow({ statusCode: 499 });
      scheduler.expectEndings({ abandon: 1 });
    });

    it("while a reply that is not streamed is read, records a 499", async () => {
      const scheduler = fakeScheduler();
      const client = new AbortController();

      await expect(
        start(scheduler, async () => brokenReply(200, () => client.abort()), {
          signal: client.signal,
        }),
      ).rejects.toThrow("reset");
      scheduler.expectEndings({ abandon: 1 });
      await expectOneRow({ statusCode: 499 });
    });

    it.each([
      ["after the early 200", 16_000],
      ["within the grace period", 0],
    ])(
      "during a stream that began %s, keeps its status",
      async (_, grantedAtMs) => {
        const scheduler = fakeScheduler(() =>
          answerAfter(grantedAtMs, "granted"),
        );
        const upstream = openUpstream();
        const reply = startStream(scheduler, async () => upstream.response);
        await scheduler.asked;
        await vi.advanceTimersByTimeAsync(15_000);
        const reader = (await reply).body!.getReader();
        upstream.write(HELLO);
        await vi.advanceTimersByTimeAsync(1_000);
        let text = "";
        while (!text.includes(HELLO)) {
          const { done, value } = await reader.read();
          expect(done).toBe(false);
          text += new TextDecoder().decode(value);
        }
        scheduler.expectEndings({});
        await reader.cancel(); // The upstream is between two chunks.

        await expectOneRow({ statusCode: 200, timings: { decodeMs: null } });
        expect(upstream.cancel).toHaveBeenCalledTimes(1);
        scheduler.expectEndings({ abandon: 1 });
        expect(traces[0].outboundResponse).toBe(HELLO);
      },
    );
  });
});
