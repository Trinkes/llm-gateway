// [fork] W17: embeddings record one `embedding` row per upstream call.
import { alwaysWaiting, fakeScheduler, REFUSED } from "./fake-scheduler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getProviderConfig } from "~/src/llm/credential-store";
import type { DecryptedProviderConfig } from "~/src/llm/credential-store";
import { recordChatRequest } from "~/src/metrics/request-logger";
import type * as RequestLogger from "~/src/metrics/request-logger";
import { embeddingsV2 } from "~/src/requests/embeddings_v2";
import type { ApiKeyAuth } from "~/src/types";

const tenant = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));

vi.mock("~/src/db/tenant", () => ({
  TenantService: class {
    async getSettings() {
      return tenant.settings;
    }
  },
}));

vi.mock("~/src/llm/credential-store", () => ({
  getProviderConfig: vi.fn(),
}));

vi.mock("~/src/metrics/request-logger", async (importOriginal) => ({
  ...(await importOriginal<typeof RequestLogger>()),
  recordChatRequest: vi.fn().mockResolvedValue(undefined),
}));

const mockGetProviderConfig = vi.mocked(getProviderConfig);
const mockRecord = vi.mocked(recordChatRequest);

const auth = {
  keyId: "key_1",
  organizationId: "org_1",
  scopes: {},
} as unknown as ApiKeyAuth;

const openai: DecryptedProviderConfig = {
  id: "pcfg_openai",
  provider: "openai",
  name: "openai",
  enabled: true,
  keys: ["sk-test"],
  settings: {},
  updatedAt: 1,
};

const pending: Promise<unknown>[] = [];

function embed(
  body: unknown = { model: "openai/text-embed", input: "hi" },
  apiKeyAuth: ApiKeyAuth = auth,
) {
  return embeddingsV2({
    request: new Request("https://gw.test/v1/embeddings", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env: {} as Env,
    apiKeyAuth,
    ctx: { waitUntil: (p) => void pending.push(p) },
  });
}

function upstream(response: Response | Error) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
}

describe("embeddingsV2 recording", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetProviderConfig.mockResolvedValue(openai);
    pending.length = 0;
    tenant.settings = {};
  });
  afterEach(() => vi.restoreAllMocks());

  it("records an embedding row with usage.prompt_tokens as input", async () => {
    const payload = JSON.stringify({
      data: [{ embedding: [0.1] }],
      usage: { prompt_tokens: 7, total_tokens: 7 },
    });
    upstream(
      new Response(payload, {
        headers: { "content-type": "application/json" },
      }),
    );

    const res = await embed();
    await Promise.all(pending);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(payload);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    const [, attempt, outcome] = mockRecord.mock.calls[0];
    expect(attempt).toMatchObject({
      organizationId: "org_1",
      apiKeyId: "key_1",
      provider: "openai",
      model: "text-embed",
      method: "embedding",
    });
    expect(outcome).toEqual({
      statusCode: 200,
      usage: { input: 7, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it.each([
    ["no usage block", JSON.stringify({ data: [] })],
    [
      "non-numeric prompt_tokens",
      JSON.stringify({ usage: { prompt_tokens: "x" } }),
    ],
    ["non-JSON body", "not json"],
  ])("records zero input tokens for %s", async (_name, payload) => {
    upstream(new Response(payload));

    const res = await embed();
    await Promise.all(pending);

    expect(await res.text()).toBe(payload);
    expect(mockRecord.mock.calls[0][2]).toMatchObject({
      statusCode: 200,
      usage: { input: 0 },
    });
  });

  it("records an upstream error status", async () => {
    upstream(new Response("boom", { status: 429 }));

    const res = await embed();
    await Promise.all(pending);

    expect(res.status).toBe(502);
    expect(mockRecord.mock.calls[0][2]).toEqual({
      statusCode: 429,
      errorMessage: "Upstream error (429): boom",
    });
  });

  // [fork] W34: what a failed connection can throw; callers must not see it.
  const rawError = "connect 192.0.2.1:8080 refused";
  it.each([
    ["an Error", new Error(rawError)],
    ["another value", rawError],
  ])(
    "records a transport failure with %s as 502, without its text in the reply",
    async (_, thrown) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(globalThis, "fetch").mockRejectedValue(thrown);

      const res = await embed();
      const sent = await res.text();
      await Promise.all(pending);

      expect(res.status).toBe(502);
      expect(sent).not.toContain(rawError);
      expect(JSON.parse(sent)).toEqual({
        error: {
          message: "Upstream request failed",
          type: "upstream_error",
          code: "upstream_error",
        },
      });
      expect(logged.mock.calls).toEqual([[thrown]]);
      expect(mockRecord.mock.calls[0][2]).toEqual({
        statusCode: 502,
        errorMessage: rawError,
      });
    },
  );

  it("logs instead of failing when the row cannot be written", async () => {
    mockRecord.mockRejectedValueOnce(new Error("d1 down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    upstream(new Response(JSON.stringify({ usage: { prompt_tokens: 1 } })));

    const res = await embed();
    await Promise.all(pending);

    expect(res.status).toBe(200);
    expect(errors).toHaveBeenCalledWith(
      "failed to record embedding metrics",
      expect.any(Error),
    );
  });

  it("records nothing when the request is rejected before upstream", async () => {
    const res = await embed({ input: "hi" });
    await Promise.all(pending);

    expect(res.status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it("defaults the content type to JSON when upstream sends none", async () => {
    upstream(new Response(new Uint8Array([123, 125])));

    const res = await embed();

    expect(res.headers.get("content-type")).toBe("application/json");
  });

  it("passes a custom base URL and embeddings path to the client", async () => {
    mockGetProviderConfig.mockResolvedValue({
      ...openai,
      settings: {
        baseUrl: "http://emb.test",
        embeddingsPath: "/v1/embed",
      },
    });
    const fetchSpy = upstream(new Response("{}"));

    await embed();

    expect(fetchSpy.mock.calls[0][0]).toBe("http://emb.test/v1/embed");
  });
});

async function errorOf(res: Response) {
  const json = (await res.json()) as { error: { code: string } };
  return [res.status, json.error.code];
}

describe("embeddingsV2 validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetProviderConfig.mockResolvedValue(openai);
    tenant.settings = {};
    pending.length = 0;
  });

  it("rejects a suspended tenant", async () => {
    tenant.settings = { status: "suspended" };
    expect(await errorOf(await embed())).toEqual([400, "tenant_suspended"]);
  });

  it("rejects an unparsable body", async () => {
    expect(await errorOf(await embed("{nope"))).toEqual([
      400,
      "invalid_request_error",
    ]);
  });

  it("rejects a missing or non-string model", async () => {
    expect(await errorOf(await embed({ model: 5 }))).toEqual([
      400,
      "invalid_request_error",
    ]);
  });

  it("rejects a bare model without a bound provider", async () => {
    expect(await errorOf(await embed({ model: "text-embed" }))).toEqual([
      400,
      "invalid_request_error",
    ]);
  });

  it("rejects a provider/ prefix with no model", async () => {
    expect(await errorOf(await embed({ model: "openai/" }))).toEqual([
      400,
      "invalid_request_error",
    ]);
  });

  it("resolves a bare model through the key's bound provider", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    const bound = {
      ...auth,
      scopes: { defaultProvider: "openai" },
    } as unknown as ApiKeyAuth;

    const res = await embed({ model: "text-embed" }, bound);
    await Promise.all(pending);

    expect(res.status).toBe(200);
    expect(mockRecord.mock.calls[0][1]).toMatchObject({
      provider: "openai",
      model: "text-embed",
    });
    vi.restoreAllMocks();
  });

  it("rejects a provider outside the key's scopes", async () => {
    const scoped = {
      ...auth,
      scopes: { providers: ["other"] },
    } as unknown as ApiKeyAuth;
    expect(await errorOf(await embed(undefined, scoped))).toEqual([
      400,
      "provider_not_allowed",
    ]);
  });

  it("rejects an unconfigured provider", async () => {
    mockGetProviderConfig.mockResolvedValue(null as never);
    expect(await errorOf(await embed())).toEqual([400, "not_configured"]);
  });

  it("rejects a disabled provider", async () => {
    mockGetProviderConfig.mockResolvedValue({ ...openai, enabled: false });
    expect(await errorOf(await embed())).toEqual([400, "provider_disabled"]);
  });

  it("rejects a provider that is not OpenAI-compatible", async () => {
    expect(
      await errorOf(await embed({ model: "anthropic/claude", input: "x" })),
    ).toEqual([400, "unsupported_provider"]);
  });

  it("rejects a model outside the allowlist", async () => {
    tenant.settings = { modelAllowlist: ["openai/other"] };
    expect(await errorOf(await embed())).toEqual([400, "model_not_allowed"]);
  });
});

// [fork] W20: a vpc provider is reached through its binding, like chat.
describe("embeddingsV2 over a vpc provider", () => {
  const box: DecryptedProviderConfig = {
    id: "pcfg_box",
    provider: "local-box",
    name: "local-box",
    enabled: true,
    keys: [],
    settings: {
      baseUrl: "http://127.0.0.1:11439",
      transport: "vpc",
      vpcBinding: "EMB",
    },
    updatedAt: 1,
  };

  function embedVia(env: object, apiKeyAuth: ApiKeyAuth = auth) {
    return embeddingsV2({
      request: new Request("https://gw.test/v1/embeddings", {
        method: "POST",
        body: JSON.stringify({ model: "local-box/bge", input: "olá" }),
      }),
      env: env as Env,
      apiKeyAuth,
      ctx: { waitUntil: (p) => void pending.push(p) },
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetProviderConfig.mockResolvedValue(box);
    pending.length = 0;
    tenant.settings = {};
  });
  afterEach(() => vi.restoreAllMocks());

  it("sends the request through the binding, not global fetch", async () => {
    const global = vi.spyOn(globalThis, "fetch");
    const binding = {
      fetch: vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ data: [], usage: { prompt_tokens: 3 } }),
          ),
        ),
    };

    const res = await embedVia({ VPC_BINDINGS: "EMB:org_1", EMB: binding });
    await Promise.all(pending);

    expect(res.status).toBe(200);
    expect(global).not.toHaveBeenCalled();
    expect(binding.fetch.mock.calls[0][0]).toBe(
      "http://127.0.0.1:11439/v1/embeddings",
    );
    expect(mockRecord.mock.calls[0][2]).toMatchObject({
      statusCode: 200,
      usage: { input: 3 },
    });
  });

  it("refuses a binding the organization is not allowed to use", async () => {
    const binding = { fetch: vi.fn() };

    const res = await embedVia({ VPC_BINDINGS: "EMB:org_2", EMB: binding });

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("not_configured");
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it("refuses a key bound to another provider", async () => {
    const binding = { fetch: vi.fn() };

    const res = await embedVia({ VPC_BINDINGS: "EMB:org_1", EMB: binding }, {
      ...auth,
      scopes: { defaultProvider: "other" },
    } as unknown as ApiKeyAuth);

    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("provider_mismatch");
    expect(binding.fetch).not.toHaveBeenCalled();
  });
});

// [fork] W31
describe("embeddingsV2 with a queue", () => {
  const payload = JSON.stringify({ data: [], usage: { prompt_tokens: 3 } });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGetProviderConfig.mockResolvedValue({
      ...openai,
      provider: "local-box",
      name: "local-box",
      keys: [],
      settings: {
        baseUrl: "http://127.0.0.1:11439",
        transport: "vpc",
        vpcBinding: "EMB",
      },
    });
    pending.length = 0;
    tenant.settings = {
      "queue:EMB:embedding": {
        revision: 1,
        limit: 1,
        keepaliveWaitS: 12,
        plainWaitS: 7,
      },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function embedQueued(
    scheduler: ReturnType<typeof fakeScheduler>,
    fetch: unknown,
    options: { body?: object; signal?: AbortSignal } = {},
  ) {
    return embeddingsV2({
      request: new Request("https://gw.test/v1/embeddings", {
        method: "POST",
        body: JSON.stringify({
          model: "local-box/bge",
          input: "hi",
          ...options.body,
        }),
        signal: options.signal,
      }),
      env: {
        VPC_BINDINGS: "EMB:org_1",
        EMB: { fetch },
        REQUEST_SCHEDULER: scheduler.namespace,
      } as unknown as Env,
      apiKeyAuth: {
        ...auth,
        name: "laptop",
        scopes: { priority: "high" },
      } as unknown as ApiKeyAuth,
      ctx: { waitUntil: (p) => void pending.push(p) },
    });
  }

  it("holds its place until the reply has been read", async () => {
    const scheduler = fakeScheduler();
    let end!: () => void;
    let markRead!: () => void;
    const read = new Promise<void>((resolve) => (markRead = resolve));
    const body = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => {
          end = () => {
            controller.enqueue(new TextEncoder().encode(payload));
            controller.close();
          };
          markRead();
          return new Promise(() => {});
        },
      },
      { highWaterMark: 0 },
    );

    const reply = embedQueued(scheduler, async () => new Response(body));
    await read;
    scheduler.expectEndings({});
    end();

    expect(await (await reply).text()).toBe(payload);
    await Promise.all(pending);
    scheduler.expectEndings({ release: 1 });
    expect(vi.getTimerCount()).toBe(0);
    const [, attempt, outcome] = mockRecord.mock.calls[0];
    expect(outcome).toMatchObject({ statusCode: 200, usage: { input: 3 } });
    expect(attempt.queue).toEqual({
      binding: "EMB",
      waitMs: 0,
      priority: "high",
      outcome: "granted",
    });
    expect(scheduler.acquire.mock.calls[0][0]).toMatchObject({
      id: attempt.inFlightId,
      kind: "embedding",
      keyName: "laptop",
      model: "bge",
      label: "Embedding",
    });
  });

  it.each([
    ["granted", () => fakeScheduler()],
    ["bypassed", () => fakeScheduler(() => Promise.reject(new Error("down")))],
  ])(
    "uses service_tier as the priority and removes it when %s",
    async (outcome, makeScheduler) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const scheduler = makeScheduler();
      const fetch = vi.fn(
        async (_url: string, _init: RequestInit) => new Response(payload),
      );

      await embedQueued(scheduler, fetch, { body: { service_tier: "flex" } });

      expect(scheduler.acquire.mock.calls[0][0].priority).toBe("low");
      expect(mockRecord.mock.calls[0][1].queue).toMatchObject({ outcome });
      expect(JSON.parse(fetch.mock.calls[0][1].body as string)).toEqual({
        model: "bge",
        input: "hi",
      });
    },
  );

  it("sends service_tier on and makes no RPC without a queue", async () => {
    tenant.settings = {};
    const scheduler = fakeScheduler();
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) => new Response(payload),
    );

    await embedQueued(scheduler, fetch, { body: { service_tier: "flex" } });

    expect(JSON.parse(fetch.mock.calls[0][1].body as string)).toMatchObject({
      service_tier: "flex",
    });
    expect(mockRecord.mock.calls[0][1].queue).toBeUndefined();
    expect(scheduler.acquire).not.toHaveBeenCalled();
    scheduler.expectEndings({});
  });

  it("refuses the call with a 503 after plainWaitS", async () => {
    const scheduler = fakeScheduler(alwaysWaiting);
    const fetch = vi.fn();

    const reply = embedQueued(scheduler, fetch);
    await scheduler.asked;
    await vi.advanceTimersByTimeAsync(6_999);
    expect(mockRecord).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    const res = await reply;
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(await res.json()).toEqual({ error: REFUSED.timeout });
    expect(fetch).not.toHaveBeenCalled();
    expect(mockRecord).toHaveBeenCalledTimes(1);
    // No usage, so the row costs nothing.
    expect(mockRecord.mock.calls[0][2]).toEqual({
      statusCode: 503,
      errorMessage: REFUSED.timeout.message,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses the call with a 503 if the queue is full", async () => {
    const fetch = vi.fn();
    const res = await embedQueued(
      fakeScheduler(async () => "full"),
      fetch,
    );

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: REFUSED.full });
    expect(fetch).not.toHaveBeenCalled();
    expect(mockRecord.mock.calls[0][2]).toMatchObject({ statusCode: 503 });
  });

  it("records a 499 if the client leaves while waiting", async () => {
    const scheduler = fakeScheduler(() => new Promise(() => {}));
    const fetch = vi.fn();
    const client = new AbortController();

    const reply = embedQueued(scheduler, fetch, { signal: client.signal });
    await scheduler.asked;
    client.abort();

    expect((await reply).status).toBe(499);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord.mock.calls[0][2]).toEqual({
      statusCode: 499,
      errorMessage: "Client left while waiting in the queue",
    });
    scheduler.expectEndings({ leave: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("abandons its place if the client leaves after the call is sent", async () => {
    const scheduler = fakeScheduler();
    const client = new AbortController();
    const fetch = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
        client.abort();
      });

    const res = await embedQueued(scheduler, fetch, { signal: client.signal });

    expect(res.status).toBe(502); // As without a queue.
    expect(mockRecord).toHaveBeenCalledTimes(1);
    scheduler.expectEndings({ abandon: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
