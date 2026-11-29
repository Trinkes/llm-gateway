// [fork] W15: OpenAI-compatible image generations over a vpc provider.
import {
  alwaysWaiting,
  answerAfter,
  fakeScheduler,
  REFUSED,
} from "./fake-scheduler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getProviderConfig } from "~/src/llm/credential-store";
import type { DecryptedProviderConfig } from "~/src/llm/credential-store";
import { checkRateLimits, settleTokenUsage } from "~/src/llm/rate-limit";
import { getModelPricing } from "~/src/metrics/cost-tracker";
import { recordChatRequest } from "~/src/metrics/request-logger";
import type * as RequestLogger from "~/src/metrics/request-logger";
import { maybeDisableAfterSpend } from "~/src/metrics/spend-guard";
import { imageGenerationsV2 } from "~/src/requests/image_generations_v2";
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

vi.mock("~/src/llm/rate-limit", () => ({
  checkRateLimits: vi.fn(),
  settleTokenUsage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/src/metrics/spend-guard", () => ({
  maybeDisableAfterSpend: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/src/metrics/cost-tracker", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/src/metrics/cost-tracker")>()),
  getModelPricing: vi.fn(),
}));

vi.mock("~/src/metrics/request-logger", async (importOriginal) => ({
  ...(await importOriginal<typeof RequestLogger>()),
  recordChatRequest: vi.fn().mockResolvedValue(undefined),
}));

const mockGetProviderConfig = vi.mocked(getProviderConfig);
const mockCheckRateLimits = vi.mocked(checkRateLimits);
const mockRecord = vi.mocked(recordChatRequest);
const mockGetModelPricing = vi.mocked(getModelPricing);
const mockSettle = vi.mocked(settleTokenUsage);
const mockSpendGuard = vi.mocked(maybeDisableAfterSpend);

/** $40 per 1M output tokens, OpenAI's image output rate. */
const IMAGE_PRICING = {
  provider: "local-box",
  model: "z-image-turbo",
  inputPer1m: 0,
  outputPer1m: 40,
  cacheReadPer1m: 0,
  cacheWritePer1m: 0,
};

/** [fork] W34: what a failed connection can throw; callers must not see it. */
const RAW_ERROR = "connect 192.0.2.1:8080 refused";
const THROWN: [string, unknown][] = [
  ["an Error", new Error(RAW_ERROR)],
  ["another value", RAW_ERROR],
];

const baseAuth = {
  keyId: "key_1",
  organizationId: "org_1",
  scopes: {},
  spendDisabledUntil: null,
} as unknown as ApiKeyAuth;

const imageBox: DecryptedProviderConfig = {
  id: "pcfg_image",
  provider: "local-box",
  name: "local-box",
  enabled: true,
  keys: [],
  settings: {
    baseUrl: "http://127.0.0.1:11436",
    transport: "vpc",
    vpcBinding: "IMAGEGEN",
  },
  updatedAt: 1,
};

const IMAGE = { created: 1, data: [{ b64_json: "AAAA" }] };

function imageResponse(): Response {
  return new Response(JSON.stringify(IMAGE), {
    headers: { "content-type": "application/json" },
  });
}

const pending: Promise<unknown>[] = [];

function generate(
  env: object,
  options: {
    body?: unknown;
    apiKeyAuth?: ApiKeyAuth;
    timing?: { graceMs: number; heartbeatMs: number; maxMs?: number };
    signal?: AbortSignal;
  } = {},
): Promise<Response> {
  const body =
    "body" in options
      ? options.body
      : {
          model: "local-box/z-image-turbo",
          prompt: "a red bicycle",
          size: "1536x1024",
          n: 1,
        };
  return imageGenerationsV2({
    request: new Request("https://gw.test/v1/images/generations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal: options.signal,
    }),
    env: env as Env,
    apiKeyAuth: options.apiKeyAuth ?? baseAuth,
    ctx: { waitUntil: (p) => void pending.push(p) },
    timing: options.timing,
  });
}

function boxEnv(binding: { fetch: unknown }) {
  return { VPC_BINDINGS: "IMAGEGEN:org_1", IMAGEGEN: binding };
}

async function settled() {
  await Promise.all(pending);
}

describe("imageGenerationsV2", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetProviderConfig.mockResolvedValue(imageBox);
    mockCheckRateLimits.mockResolvedValue({ allowed: true });
    mockGetModelPricing.mockResolvedValue(IMAGE_PRICING);
    tenant.settings = {};
    pending.length = 0;
  });

  it("forwards to the binding and streams the body back", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await generate(boxEnv(binding));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual(IMAGE);
    expect(binding.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = binding.fetch.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:11436/v1/images/generations");
    expect(JSON.parse(init.body)).toEqual({
      model: "z-image-turbo",
      prompt: "a red bicycle",
      size: "1536x1024",
      n: 1,
    });
  });

  // [fork] W18
  it("sends the upstream id for a model alias", async () => {
    mockGetProviderConfig.mockResolvedValue({
      ...imageBox,
      settings: {
        ...imageBox.settings,
        modelAliases: { "z-image-turbo": "sd-cpp-local" },
      },
    });
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding));
    await settled();

    expect(JSON.parse(binding.fetch.mock.calls[0][1].body).model).toBe(
      "sd-cpp-local",
    );
    expect(mockRecord.mock.calls[0][1]).toMatchObject({
      model: "z-image-turbo",
    });
  });

  it("records an image row", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding));
    await settled();

    expect(mockRecord).toHaveBeenCalledTimes(1);
    const [, attempt, outcome] = mockRecord.mock.calls[0];
    expect(attempt).toMatchObject({
      organizationId: "org_1",
      apiKeyId: "key_1",
      provider: "local-box",
      model: "z-image-turbo",
      method: "image",
    });
    // Default body: 1536x1024, no quality (high) → 6240 tokens at $40 / 1M.
    expect(outcome).toEqual({ statusCode: 200, costUsd: 0.2496, units: 1 });
    expect(mockGetModelPricing).toHaveBeenCalledWith(
      expect.anything(),
      "local-box",
      "z-image-turbo",
    );
  });

  it("prices by size, quality and n", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding), {
      body: {
        model: "local-box/z-image-turbo",
        prompt: "a cat",
        size: "1024x1024",
        quality: "low",
        n: 2,
      },
    });
    await settled();

    // 2 × 272 tokens at $40 / 1M.
    expect(mockRecord.mock.calls[0][2]).toMatchObject({ costUsd: 0.02176 });
  });

  it("keeps image tokens out of the token columns", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding));
    await settled();

    expect(mockRecord.mock.calls[0][2]).not.toHaveProperty("usage");
  });

  it("settles image tokens and checks spend caps after a priced success", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding));
    await settled();

    expect(mockSettle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ organizationId: "org_1", actualTokens: 6240 }),
    );
    expect(mockSpendGuard).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "key_1",
      {},
    );
  });

  it("skips the spend check when the model is priced at 0", async () => {
    mockGetModelPricing.mockResolvedValueOnce({
      ...IMAGE_PRICING,
      outputPer1m: 0,
    });
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding));
    await settled();

    expect(mockSpendGuard).not.toHaveBeenCalled();
    expect(mockSettle).toHaveBeenCalled();
  });

  it("forwards the image count it charged for", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding), {
      body: { model: "local-box/z-image-turbo", prompt: "a cat", n: 50 },
    });
    await settled();

    const sent = JSON.parse(binding.fetch.mock.calls[0][1].body as string);
    expect(sent.n).toBe(1);
  });

  it("leaves n out upstream when the client left it out", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding), {
      body: { model: "local-box/z-image-turbo", prompt: "a cat" },
    });

    const sent = JSON.parse(binding.fetch.mock.calls[0][1].body as string);
    expect(sent).not.toHaveProperty("n");
  });

  it.each(["1024 X 1024", "big", 42, "0x1024"])(
    "refuses size %j that cannot be priced",
    async (size) => {
      const binding = { fetch: vi.fn() };

      const res = await generate(boxEnv(binding), {
        body: { model: "local-box/z-image-turbo", prompt: "a cat", size },
      });

      expect(res.status).toBe(400);
      expect(binding.fetch).not.toHaveBeenCalled();
    },
  );

  // [fork] W29
  it("refuses an oversized image before it reaches the upstream", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await generate(boxEnv(binding), {
      body: {
        model: "local-box/z-image-turbo",
        prompt: "a cat",
        size: "2048x2048",
      },
    });

    expect(res.status).toBe(400);
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  // [fork] W29: sd-cpp lets this tag replace the size and count we checked.
  it.each([
    'a cat <sd_cpp_extra_args>{"width":512}</sd_cpp_extra_args>',
    'a cat <sd_cpp_extra_args>{"width":512}',
    "<sd_cpp_<sd_cpp_extra_args>{}</sd_cpp_extra_args>extra_args>",
  ])("refuses the prompt %j before it reaches the upstream", async (prompt) => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await generate(boxEnv(binding), {
      body: { model: "local-box/z-image-turbo", prompt, size: "1024x1024" },
    });

    expect(res.status).toBe(400);
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it("accepts size auto", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await generate(boxEnv(binding), {
      body: { model: "local-box/z-image-turbo", prompt: "a cat", size: "auto" },
    });

    expect(res.status).toBe(200);
  });

  it("accepts size null as a 1024x1024 image and sends no size", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await generate(boxEnv(binding), {
      body: { model: "local-box/z-image-turbo", prompt: "a cat", size: null },
    });
    await settled();

    expect(res.status).toBe(200);
    expect(mockSettle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ actualTokens: 4160 }),
    );
    const sent = JSON.parse(binding.fetch.mock.calls[0][1].body as string);
    expect(sent).not.toHaveProperty("size");
  });

  it("records a failed generation at cost 0 without a price lookup", async () => {
    const binding = {
      fetch: vi.fn().mockResolvedValue(new Response("boom", { status: 500 })),
    };

    await generate(boxEnv(binding));
    await settled();

    expect(mockRecord.mock.calls[0][2]).toMatchObject({
      statusCode: 500,
      costUsd: 0,
    });
    expect(mockGetModelPricing).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
    expect(mockSpendGuard).not.toHaveBeenCalled();
  });

  it.each([
    [4, 4],
    [undefined, 1],
    [0, 1],
    [11, 1],
    ["2", 1],
  ])("records units for n=%j as %i", async (n, units) => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding), {
      body: { model: "local-box/z-image-turbo", prompt: "a cat", n },
    });
    await settled();

    expect(mockRecord.mock.calls[0][2]).toMatchObject({ units });
  });

  it("records units only for successful generations", async () => {
    const binding = {
      fetch: vi.fn().mockResolvedValue(new Response("boom", { status: 500 })),
    };

    await generate(boxEnv(binding), {
      body: { model: "local-box/z-image-turbo", prompt: "a cat", n: 3 },
    });
    await settled();

    expect(mockRecord.mock.calls[0][2]).toMatchObject({
      statusCode: 500,
      units: null,
    });
  });

  it("logs instead of failing when the request row cannot be written", async () => {
    mockRecord.mockRejectedValueOnce(new Error("d1 down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await generate(boxEnv(binding));
    await settled();

    expect(res.status).toBe(200);
    expect(errors).toHaveBeenCalledWith(
      "failed to record image metrics",
      expect.any(Error),
    );
    errors.mockRestore();
  });

  it("estimates image tokens for the rate limiter", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding), {
      body: {
        model: "local-box/z-image-turbo",
        prompt: "a cat",
        size: "1024x1024",
        quality: "low",
        n: 2,
      },
    });

    expect(mockCheckRateLimits).toHaveBeenCalledTimes(1);
    expect(mockCheckRateLimits.mock.calls[0][1]).toMatchObject({
      organizationId: "org_1",
      apiKeyId: "key_1",
      estimatedTokens: 544,
    });
  });

  // [fork] W30
  it("renders and charges a quality the provider's own way", async () => {
    mockGetProviderConfig.mockResolvedValue({
      ...imageBox,
      settings: {
        ...imageBox.settings,
        imageQuality: { low: { sigmas: [1, 0.5, 0], cost: 0.5 } },
      },
    });
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(boxEnv(binding), {
      body: {
        model: "local-box/z-image-turbo",
        prompt: "a cat",
        size: "1024x1024",
        quality: "low",
        n: 2,
      },
    });
    await settled();

    expect(JSON.parse(binding.fetch.mock.calls[0][1].body).prompt).toBe(
      'a cat <sd_cpp_extra_args>{"sample_params":{"custom_sigmas":[1,0.5,0]}}</sd_cpp_extra_args>',
    );
    // Half of 4160 tokens, for 2 images.
    expect(mockCheckRateLimits.mock.calls[0][1]).toMatchObject({
      estimatedTokens: 4160,
    });
    expect(mockRecord.mock.calls[0][2].costUsd).toBeCloseTo(
      (4160 * 40) / 1e6,
      10,
    );
  });

  it("keeps the upstream status within the grace period", async () => {
    const binding = {
      fetch: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: "bad size" } }), {
          status: 400,
        }),
      ),
    };

    const res = await generate(boxEnv(binding));
    const body = (await res.json()) as {
      error: { type: string; message: string };
    };
    await settled();

    expect(res.status).toBe(400);
    expect(body.error.type).toBe("upstream_error");
    expect(body.error.message).toContain("bad size");
    expect(mockRecord.mock.calls[0][2]).toMatchObject({ statusCode: 400 });
  });

  // [fork] W34
  it.each(THROWN)(
    "returns 502 without the text when the upstream call throws %s",
    async (_, thrown) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const binding = { fetch: vi.fn().mockRejectedValue(thrown) };

      const res = await generate(boxEnv(binding));
      const sent = await res.text();
      await settled();

      expect(res.status).toBe(502);
      expect(sent).not.toContain(RAW_ERROR);
      expect(JSON.parse(sent)).toEqual({
        error: {
          message: "Upstream request failed",
          type: "upstream_error",
          code: "upstream_error",
        },
      });
      expect(logged.mock.calls).toEqual([[thrown]]);
      logged.mockRestore();
      expect(mockRecord).toHaveBeenCalledTimes(1);
      expect(mockRecord.mock.calls[0][2]).toMatchObject({
        statusCode: 502,
        errorMessage: RAW_ERROR,
      });
    },
  );

  it.each([
    ["no model", {}],
    ["no prompt", { model: "local-box/z-image-turbo" }],
    ["empty prompt", { model: "local-box/z-image-turbo", prompt: "  " }],
    ["non-string prompt", { model: "local-box/z-image-turbo", prompt: 42 }],
    ["a bare model without a bound provider", { model: "z", prompt: "x" }],
    ["invalid JSON", "{nope"],
    ["an array body", "[]"],
    ["a null body", "null"],
  ])("rejects a body with %s before any upstream call", async (_, body) => {
    const binding = { fetch: vi.fn() };

    const res = await generate(boxEnv(binding), { body });
    const json = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(400);
    expect(json.error.code).toBe("invalid_request_error");
    expect(binding.fetch).not.toHaveBeenCalled();
    expect(mockCheckRateLimits).not.toHaveBeenCalled();
  });

  it("uses the key's default provider for a bare model", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };
    const apiKeyAuth = {
      ...baseAuth,
      scopes: { defaultProvider: "local-box" },
    } as ApiKeyAuth;

    const res = await generate(boxEnv(binding), {
      apiKeyAuth,
      body: { model: "z-image-turbo", prompt: "a cat" },
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(binding.fetch.mock.calls[0][1].body).model).toBe(
      "z-image-turbo",
    );
  });

  // A key bound to a provider only ever routes to that provider (as chat).
  it("refuses a key bound to another provider", async () => {
    const binding = { fetch: vi.fn() };
    const apiKeyAuth = {
      ...baseAuth,
      scopes: { defaultProvider: "local-chat" },
    } as ApiKeyAuth;

    const res = await generate(boxEnv(binding), { apiKeyAuth });
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("provider_mismatch");
    expect(binding.fetch).not.toHaveBeenCalled();
    expect(mockCheckRateLimits).not.toHaveBeenCalled();
  });

  it("accepts a bound key that lists the provider", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };
    const apiKeyAuth = {
      ...baseAuth,
      scopes: {
        defaultProvider: "local-chat",
        providers: ["local-chat", "local-box"],
      },
    } as ApiKeyAuth;

    const res = await generate(boxEnv(binding), { apiKeyAuth });

    expect(res.status).toBe(200);
  });

  it("accepts a bound key naming its own provider explicitly", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };
    const apiKeyAuth = {
      ...baseAuth,
      scopes: { defaultProvider: "local-box" },
    } as ApiKeyAuth;

    const res = await generate(boxEnv(binding), { apiKeyAuth });

    expect(res.status).toBe(200);
  });

  it("returns 429 when rate limited", async () => {
    mockCheckRateLimits.mockResolvedValue({ allowed: false, retryAfter: 7 });
    const binding = { fetch: vi.fn() };

    const res = await generate(boxEnv(binding));
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("7");
    expect(body.error.code).toBe("rate_limit_exceeded");
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it("defaults Retry-After to 1 second", async () => {
    mockCheckRateLimits.mockResolvedValue({ allowed: false });

    const res = await generate(boxEnv({ fetch: vi.fn() }));

    expect(res.headers.get("Retry-After")).toBe("1");
  });

  it("refuses a key without the provider in scope", async () => {
    const binding = { fetch: vi.fn() };
    const apiKeyAuth = {
      ...baseAuth,
      scopes: { providers: ["other"] },
    } as ApiKeyAuth;

    const res = await generate(boxEnv(binding), { apiKeyAuth });
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("provider_not_allowed");
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it("refuses a model outside the key's model list", async () => {
    const apiKeyAuth = {
      ...baseAuth,
      scopes: { models: ["local-box/other-model"] },
    } as ApiKeyAuth;

    const res = await generate(boxEnv({ fetch: vi.fn() }), { apiKeyAuth });
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("model_not_allowed");
  });

  it("refuses a key whose spend cap is reached", async () => {
    const apiKeyAuth = {
      ...baseAuth,
      spendDisabledUntil: Date.now() / 1000 + 60,
    } as ApiKeyAuth;

    const res = await generate(boxEnv({ fetch: vi.fn() }), { apiKeyAuth });
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(402);
    expect(body.error.code).toBe("spend_limit_exceeded");
  });

  it("refuses a tenant whose spend limit is reached", async () => {
    tenant.settings = { spendDisabledUntil: Date.now() / 1000 + 60 };

    const res = await generate(boxEnv({ fetch: vi.fn() }));

    expect(res.status).toBe(402);
  });

  it("refuses a suspended tenant", async () => {
    tenant.settings = { status: "suspended" };

    const res = await generate(boxEnv({ fetch: vi.fn() }));
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("tenant_suspended");
  });

  it("returns not_configured for an unknown provider", async () => {
    mockGetProviderConfig.mockResolvedValue(null);

    const res = await generate(boxEnv({ fetch: vi.fn() }));
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("not_configured");
  });

  it("refuses a disabled provider", async () => {
    mockGetProviderConfig.mockResolvedValue({ ...imageBox, enabled: false });

    const res = await generate(boxEnv({ fetch: vi.fn() }));
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("provider_disabled");
  });

  it("refuses a provider that is not OpenAI-compatible", async () => {
    mockGetProviderConfig.mockResolvedValue({
      ...imageBox,
      provider: "anthropic",
    });

    const res = await generate(boxEnv({ fetch: vi.fn() }), {
      body: { model: "anthropic/claude", prompt: "a cat" },
    });
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("unsupported_provider");
  });

  it("defaults the content type of a body-less upstream reply", async () => {
    const binding = {
      fetch: vi.fn().mockResolvedValue(new Response(null, { status: 200 })),
    };

    const res = await generate(boxEnv(binding));

    expect(res.headers.get("content-type")).toBe("application/json");
  });

  it("aborts the upstream call when the client request is aborted", async () => {
    let upstreamSignal: AbortSignal | undefined;
    const binding = {
      fetch: vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            upstreamSignal = init.signal ?? undefined;
            init.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      ),
    };
    const client = new AbortController();

    const pendingRes = generate(boxEnv(binding), { signal: client.signal });
    await new Promise((resolve) => setTimeout(resolve, 5));
    client.abort();
    const res = await pendingRes;

    expect(upstreamSignal?.aborted).toBe(true);
    expect(res.status).toBe(502);
  });

  it("returns not_configured when the binding is not allowlisted", async () => {
    const binding = { fetch: vi.fn() };

    const res = await generate({ VPC_BINDINGS: "", IMAGEGEN: binding });
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("not_configured");
    expect(binding.fetch).not.toHaveBeenCalled();
    expect(mockCheckRateLimits).not.toHaveBeenCalled();
  });
});

describe("imageGenerationsV2 with a public provider", () => {
  const globalFetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", globalFetch);
    mockCheckRateLimits.mockResolvedValue({ allowed: true });
    mockGetModelPricing.mockResolvedValue(IMAGE_PRICING);
    tenant.settings = {};
    pending.length = 0;
  });
  afterEach(() => vi.unstubAllGlobals());

  // Image rows are recorded at cost 0, so a paid public provider would bypass
  // spend caps: only vpc (self-hosted) providers may serve this route.
  it("refuses a public provider", async () => {
    mockGetProviderConfig.mockResolvedValue({
      ...imageBox,
      provider: "openai",
      keys: ["sk-test"],
      settings: {},
    });

    const res = await generate(
      {},
      { body: { model: "openai/gpt-image-1", prompt: "a cat" } },
    );
    const body = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("unsupported_provider");
    expect(globalFetch).not.toHaveBeenCalled();
    expect(mockCheckRateLimits).not.toHaveBeenCalled();
  });
});

describe("imageGenerationsV2 heartbeat", () => {
  const timing = { graceMs: 20, heartbeatMs: 10 };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetProviderConfig.mockResolvedValue(imageBox);
    mockCheckRateLimits.mockResolvedValue({ allowed: true });
    mockGetModelPricing.mockResolvedValue(IMAGE_PRICING);
    tenant.settings = {};
    pending.length = 0;
  });

  function slowUpstream(settle: () => Promise<Response>, afterMs = 60) {
    let signal: AbortSignal | undefined;
    const binding = {
      fetch: vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise<Response>((resolve, reject) => {
          setTimeout(() => settle().then(resolve, reject), afterMs);
        });
      }),
    };
    return { binding, signal: () => signal };
  }

  it("sends spaces then the image when the upstream is slow", async () => {
    let answered = false;
    const { binding } = slowUpstream(async () => {
      answered = true;
      return imageResponse();
    });

    const res = await generate(boxEnv(binding), { timing });

    expect(answered).toBe(false);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    const text = await res.text();
    expect(text).toMatch(/^ {2,}\{"created":1/);
    expect(JSON.parse(text)).toEqual(IMAGE);
    await settled();
    expect(mockRecord.mock.calls[0][2]).toMatchObject({
      statusCode: 200,
      costUsd: 0.2496,
    });
  });

  it("answers normally when the upstream is fast", async () => {
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await generate(boxEnv(binding), { timing });

    expect((await res.text()).startsWith("{")).toBe(true);
  });

  it("reports an error object after the commit", async () => {
    const { binding } = slowUpstream(
      async () => new Response("boom", { status: 500 }),
    );

    const res = await generate(boxEnv(binding), { timing });
    const parsed = JSON.parse(await res.text());
    await settled();

    expect(res.status).toBe(200);
    expect(parsed.error).toEqual({
      message: expect.stringContaining("boom"),
      type: "upstream_error",
      code: 500,
    });
    expect(mockRecord.mock.calls[0][2]).toMatchObject({
      statusCode: 500,
      costUsd: 0,
    });
  });

  // [fork] W34
  describe.each(THROWN)("if the upstream throws %s", (_, thrown) => {
    it.each<[string, () => Promise<Response>]>([
      ["instead of a reply", () => Promise.reject(thrown)],
      [
        "while its reply is read",
        async () =>
          new Response(
            new ReadableStream({
              pull: (controller) => controller.error(thrown),
            }),
          ),
      ],
    ])(
      "%s, reports 502 without the text after the commit",
      async (__, settle) => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const { binding } = slowUpstream(settle);

        const res = await generate(boxEnv(binding), { timing });
        const sent = await res.text();
        await settled();

        expect(res.status).toBe(200);
        expect(sent).toMatch(/^ +\{/);
        expect(sent).not.toContain(RAW_ERROR);
        expect(JSON.parse(sent)).toEqual({
          error: {
            message: "Upstream request failed",
            type: "upstream_error",
            code: 502,
          },
        });
        expect(logged.mock.calls).toEqual([[thrown]]);
        logged.mockRestore();
        expect(mockRecord).toHaveBeenCalledTimes(1);
        expect(mockRecord.mock.calls[0][2]).toMatchObject({
          statusCode: 502,
          errorMessage: RAW_ERROR,
        });
      },
    );
  });

  it("does not log the abort after the client leaves", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { binding } = slowUpstream(() =>
      Promise.reject(new Error("aborted")),
    );

    const res = await generate(boxEnv(binding), { timing });
    await res.body!.cancel();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await settled();

    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
    expect(mockRecord.mock.calls[0][2]).toMatchObject({
      statusCode: 499,
      errorMessage: "aborted",
    });
  });

  it("aborts the upstream when the client goes away", async () => {
    const clears = vi.spyOn(globalThis, "clearInterval");
    const { binding, signal } = slowUpstream(async () => imageResponse(), 500);

    const res = await generate(boxEnv(binding), { timing });
    const reader = res.body!.getReader();
    const first = await reader.read();
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(new TextDecoder().decode(first.value)).toBe(" ");
    expect(signal()?.aborted).toBe(true);
    expect(clears).toHaveBeenCalled();
    clears.mockRestore();
  });

  it("stops cleanly when the client leaves before the upstream answers", async () => {
    const { binding } = slowUpstream(async () => imageResponse(), 60);

    const res = await generate(boxEnv(binding), { timing });
    await res.body!.cancel();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await settled();

    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord.mock.calls[0][2]).toMatchObject({ statusCode: 499 });
  });

  it("records one row when the error cannot reach a departed client", async () => {
    const { binding } = slowUpstream(
      async () => new Response("boom", { status: 500 }),
    );

    const res = await generate(boxEnv(binding), { timing });
    await res.body!.cancel();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await settled();

    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord.mock.calls[0][2]).toMatchObject({ statusCode: 500 });
  });

  it("gives up with a 504 error object after the maximum wait", async () => {
    const { binding, signal } = slowUpstream(async () => imageResponse(), 5000);

    const res = await generate(boxEnv(binding), {
      timing: { ...timing, maxMs: 60 },
    });
    const parsed = JSON.parse(await res.text());
    await settled();

    expect(res.status).toBe(200);
    expect(parsed.error).toEqual({
      message: expect.stringContaining("did not answer"),
      type: "upstream_error",
      code: 504,
    });
    expect(signal()?.aborted).toBe(true);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord.mock.calls[0][2]).toMatchObject({ statusCode: 504 });
  });

  it("closes with only spaces when a slow upstream sends no body", async () => {
    const { binding } = slowUpstream(
      async () => new Response(null, { status: 200 }),
    );

    const res = await generate(boxEnv(binding), { timing });

    expect((await res.text()).trim()).toBe("");
  });
});

// [fork] W31
describe("imageGenerationsV2 with a queue", () => {
  type Scheduler = ReturnType<typeof fakeScheduler>;

  const highKey = {
    ...baseAuth,
    name: "laptop",
    scopes: { priority: "high" },
  } as ApiKeyAuth;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGetProviderConfig.mockResolvedValue(imageBox);
    mockCheckRateLimits.mockResolvedValue({ allowed: true });
    mockGetModelPricing.mockResolvedValue(IMAGE_PRICING);
    tenant.settings = {
      "queue:IMAGEGEN:image": {
        revision: 1,
        limit: 1,
        keepaliveWaitS: 40,
        plainWaitS: 5,
      },
    };
    pending.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function queueEnv(scheduler: Scheduler, binding: { fetch: unknown }) {
    return { ...boxEnv(binding), REQUEST_SCHEDULER: scheduler.namespace };
  }

  /** An upstream that only fails, when its signal aborts. */
  function hangingUpstream() {
    let signal: AbortSignal | undefined;
    const fetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init.signal!;
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    return { fetch, signal: () => signal };
  }

  /** An upstream whose reply has arrived up to its first bytes. */
  function openReply() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    const write = (text: string) =>
      controller.enqueue(new TextEncoder().encode(text));
    write('{"created":');
    return {
      response: new Response(body),
      end: () => {
        write("1}");
        controller.close();
      },
    };
  }

  function start(
    scheduler: Scheduler,
    binding: { fetch: unknown },
    options: Parameters<typeof generate>[1] = {},
  ) {
    return generate(queueEnv(scheduler, binding), options);
  }

  /** As `start`, up to the 200 that ends the grace period. */
  async function startSlow(scheduler: Scheduler, binding: { fetch: unknown }) {
    const reply = start(scheduler, binding);
    await scheduler.asked;
    await vi.advanceTimersByTimeAsync(15_000);
    return reply;
  }

  /** One row, which cost nothing, and no timer is left. */
  async function expectOneFreeRow(statusCode: number, errorMessage?: string) {
    await settled();
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord.mock.calls[0][2]).toMatchObject({
      statusCode,
      costUsd: 0,
      units: null,
      ...(errorMessage ? { errorMessage } : {}),
    });
    expect(mockSettle).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  }

  it("queues the call under its in-flight id, label and key", async () => {
    const scheduler = fakeScheduler();
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await start(scheduler, binding, { apiKeyAuth: highKey });
    expect(await res.json()).toEqual(IMAGE);
    await settled();

    const [, attempt, outcome] = mockRecord.mock.calls[0];
    expect(outcome).toEqual({ statusCode: 200, costUsd: 0.2496, units: 1 });
    expect(attempt.queue).toEqual({
      binding: "IMAGEGEN",
      waitMs: 0,
      priority: "high",
      outcome: "granted",
    });
    expect(scheduler.acquire).toHaveBeenCalledTimes(1);
    expect(scheduler.acquire.mock.calls[0][0]).toMatchObject({
      id: attempt.inFlightId,
      binding: "IMAGEGEN",
      kind: "image",
      priority: "high",
      keyName: "laptop",
      model: "z-image-turbo",
      label: "Image generation",
    });
    expect(scheduler.release.mock.calls).toEqual([[attempt.inFlightId]]);
    scheduler.expectEndings({ release: 1 });
    expect(binding.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["granted", fakeScheduler, "granted"],
    [
      "bypassed",
      () => fakeScheduler(() => Promise.reject(new Error("down"))),
      "bypassed",
    ],
  ])(
    "uses service_tier as the priority and removes it when %s",
    async (_, makeScheduler, outcome) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const scheduler = makeScheduler();
      const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

      await start(scheduler, binding, {
        apiKeyAuth: highKey,
        body: {
          model: "local-box/z-image-turbo",
          prompt: "a cat",
          service_tier: "flex",
        },
      });
      await settled();

      expect(scheduler.acquire.mock.calls[0][0].priority).toBe("low");
      expect(mockRecord.mock.calls[0][1].queue).toMatchObject({
        priority: "low",
        outcome,
      });
      expect(JSON.parse(binding.fetch.mock.calls[0][1].body)).toEqual({
        model: "z-image-turbo",
        prompt: "a cat",
      });
    },
  );

  it.each([
    ["there are no queues", {}],
    [
      "only another kind has one",
      { "queue:IMAGEGEN:chat": { revision: 1, limit: 1 } },
    ],
    [
      "only another backend has one",
      { "queue:OTHER:image": { revision: 1, limit: 1 } },
    ],
  ])("sends service_tier on and makes no RPC if %s", async (_, settings) => {
    tenant.settings = settings;
    const scheduler = fakeScheduler();
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    await generate(queueEnv(scheduler, binding), {
      body: {
        model: "local-box/z-image-turbo",
        prompt: "a cat",
        service_tier: "flex",
      },
    });
    await settled();

    expect(JSON.parse(binding.fetch.mock.calls[0][1].body).service_tier).toBe(
      "flex",
    );
    expect(mockRecord.mock.calls[0][1].queue).toBeUndefined();
    expect(scheduler.acquire).not.toHaveBeenCalled();
    expect(scheduler.renew).not.toHaveBeenCalled();
    scheduler.expectEndings({});
  });

  it("waits for its place and then sends the call once", async () => {
    const scheduler = fakeScheduler(() => answerAfter(18_000, "granted"));
    const binding = { fetch: vi.fn().mockResolvedValue(imageResponse()) };

    const res = await startSlow(scheduler, binding);
    const text = res.text();
    expect(binding.fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);

    expect(JSON.parse(await text)).toEqual(IMAGE);
    expect(binding.fetch).toHaveBeenCalledTimes(1);
    await settled();
    expect(mockRecord.mock.calls[0][1].queue?.waitMs).toBe(18_000);
    expect(mockRecord.mock.calls[0][2].statusCode).toBe(200);
    scheduler.expectEndings({ release: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("refuses a call", () => {
    it("with a real 503 if the queue is full", async () => {
      const scheduler = fakeScheduler(async () => "full");
      const binding = { fetch: vi.fn() };

      const res = await start(scheduler, binding);

      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("30");
      expect(await res.json()).toEqual({ error: REFUSED.full });
      expect(binding.fetch).not.toHaveBeenCalled();
      await expectOneFreeRow(503, REFUSED.full.message);
      expect(mockRecord.mock.calls[0][1].queue?.outcome).toBe("full");
    });

    it("with a real 503 if the wait ends within the grace period", async () => {
      tenant.settings = {
        "queue:IMAGEGEN:image": { revision: 1, limit: 1, keepaliveWaitS: 10 },
      };
      const scheduler = fakeScheduler(alwaysWaiting);
      const reply = generate(queueEnv(scheduler, { fetch: vi.fn() }));
      await scheduler.asked;
      await vi.advanceTimersByTimeAsync(10_000);

      const res = await reply;
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("30");
      expect(await res.json()).toEqual({ error: REFUSED.timeout });
      await expectOneFreeRow(503, REFUSED.timeout.message);
    });

    it("after spaces when keepaliveWaitS has passed", async () => {
      const scheduler = fakeScheduler(alwaysWaiting);
      const binding = { fetch: vi.fn() };

      const res = await startSlow(scheduler, binding);
      const text = res.text();
      await vi.advanceTimersByTimeAsync(24_999);
      expect(mockRecord).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(res.status).toBe(200);
      // At 15, 25 and 35 s.
      expect(await text).toBe(
        "   " + JSON.stringify({ error: REFUSED.timeout }),
      );
      expect(binding.fetch).not.toHaveBeenCalled();
      await expectOneFreeRow(503, REFUSED.timeout.message);
      expect(mockRecord.mock.calls[0][1].queue).toMatchObject({
        waitMs: 40_000,
        outcome: "timeout",
      });
    });

    it("after spaces if the queue is full by then", async () => {
      let polls = 0;
      const scheduler = fakeScheduler(async (call) =>
        ++polls > 1 ? "full" : alwaysWaiting(call),
      );
      const text = (await startSlow(scheduler, { fetch: vi.fn() })).text();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(await text).toBe(" " + JSON.stringify({ error: REFUSED.full }));
      await expectOneFreeRow(503, REFUSED.full.message);
    });
  });

  describe("the upstream limit", () => {
    it.each([
      ["when the call is sent, if that is after the 200", 20_000, 620_000],
      ["at the 200, if the call was sent before it", 5_000, 615_000],
    ])("starts %s", async (_, grantedAtMs, endsAtMs) => {
      const scheduler = fakeScheduler(() =>
        answerAfter(grantedAtMs, "granted"),
      );
      const upstream = hangingUpstream();
      let releasedBeforeAbort: boolean | undefined;
      scheduler.release.mockImplementation(async () => {
        releasedBeforeAbort = !upstream.signal()!.aborted;
      });

      const res = await startSlow(scheduler, upstream);
      const text = res.text();
      await vi.advanceTimersByTimeAsync(endsAtMs - 15_000 - 1);
      expect(upstream.signal()!.aborted).toBe(false);
      scheduler.expectEndings({});
      await vi.advanceTimersByTimeAsync(1);

      expect(JSON.parse(await text).error).toEqual({
        message: "Upstream did not answer within 600 s",
        type: "upstream_error",
        code: 504,
      });
      expect(upstream.signal()!.aborted).toBe(true);
      expect(releasedBeforeAbort).toBe(true);
      scheduler.expectEndings({ release: 1 });
      await expectOneFreeRow(504);
    });

    it("does not run during a wait longer than itself", async () => {
      tenant.settings = {
        "queue:IMAGEGEN:image": { revision: 1, limit: 1, keepaliveWaitS: 900 },
      };
      const scheduler = fakeScheduler(alwaysWaiting);
      const text = (await startSlow(scheduler, { fetch: vi.fn() })).text();
      await vi.advanceTimersByTimeAsync(885_000);

      expect(JSON.parse(await text)).toEqual({ error: REFUSED.timeout });
      await expectOneFreeRow(503);
    });
  });

  describe("if the client leaves", () => {
    it("while waiting after the 200, never sends the call", async () => {
      const scheduler = fakeScheduler(alwaysWaiting);
      const binding = { fetch: vi.fn() };

      const res = await startSlow(scheduler, binding);
      await res.body!.cancel();
      await vi.advanceTimersByTimeAsync(0);
      expect(mockRecord).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5_000); // The open poll answers.

      await expectOneFreeRow(499, "Client left while waiting in the queue");
      expect(mockRecord.mock.calls[0][1].queue?.outcome).toBe("left");
      expect(scheduler.acquire).toHaveBeenCalledTimes(1);
      scheduler.expectEndings({ leave: 2 }); // At once and after that poll.
      expect(binding.fetch).not.toHaveBeenCalled();
    });

    it("while waiting within the grace period, never sends the call", async () => {
      const scheduler = fakeScheduler(alwaysWaiting);
      const binding = { fetch: vi.fn() };
      const client = new AbortController();

      const reply = generate(queueEnv(scheduler, binding), {
        signal: client.signal,
      });
      await scheduler.asked;
      client.abort();

      expect((await reply).status).toBe(499);
      expect(binding.fetch).not.toHaveBeenCalled();
      scheduler.expectEndings({ leave: 1 });
      await vi.advanceTimersByTimeAsync(20_000); // The open poll answers.
      await expectOneFreeRow(499);
    });

    it("before the call is queued, never queues it", async () => {
      const scheduler = fakeScheduler();
      const binding = { fetch: vi.fn() };
      const client = new AbortController();
      mockCheckRateLimits.mockImplementation(async () => {
        client.abort();
        return { allowed: true };
      });

      const res = await generate(queueEnv(scheduler, binding), {
        signal: client.signal,
      });

      expect(res.status).toBe(499);
      expect(scheduler.acquire).not.toHaveBeenCalled();
      expect(binding.fetch).not.toHaveBeenCalled();
      scheduler.expectEndings({});
      await expectOneFreeRow(499);
    });

    it("after the call is sent, abandons its place", async () => {
      const scheduler = fakeScheduler();
      const upstream = hangingUpstream();

      const res = await startSlow(scheduler, upstream);
      await res.body!.cancel();
      await vi.advanceTimersByTimeAsync(0);

      expect(upstream.signal()!.aborted).toBe(true);
      scheduler.expectEndings({ abandon: 1 });
      await expectOneFreeRow(499);
    });

    it("during the reply, abandons its place", async () => {
      const scheduler = fakeScheduler();
      const { response } = openReply();
      const binding = {
        fetch: vi.fn(
          (_url: string, _init: RequestInit) =>
            new Promise<Response>((resolve) =>
              setTimeout(() => resolve(response), 20_000),
            ),
        ),
      };

      const res = await startSlow(scheduler, binding);
      await vi.advanceTimersByTimeAsync(5_000);
      scheduler.expectEndings({});
      // The route now waits to write the first bytes, which nobody reads.
      await res.body!.cancel();
      await vi.advanceTimersByTimeAsync(0);

      expect(binding.fetch.mock.calls[0][1].signal!.aborted).toBe(true);
      scheduler.expectEndings({ abandon: 1 });
      await expectOneFreeRow(499);
    });

    it("during a reply without heartbeats, abandons its place", async () => {
      const scheduler = fakeScheduler();
      const { response } = openReply();

      const res = await start(scheduler, {
        fetch: vi.fn().mockResolvedValue(response),
      });
      await res.body!.cancel();

      scheduler.expectEndings({ abandon: 1 });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("gives its place back", () => {
    it("when the body ends, not at the headers", async () => {
      const scheduler = fakeScheduler();
      const { response, end } = openReply();

      const res = await start(scheduler, {
        fetch: vi.fn().mockResolvedValue(response),
      });
      const text = res.text();
      await vi.advanceTimersByTimeAsync(0);
      scheduler.expectEndings({});
      end();

      expect(await text).toBe('{"created":1}');
      scheduler.expectEndings({ release: 1 });
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      ["an upstream error", async () => new Response("boom", { status: 500 })],
      ["a failed call", () => Promise.reject(new Error("tunnel down"))],
      ["a reply without a body", async () => new Response(null)],
    ])("after %s, with or without heartbeats", async (_, answer) => {
      const direct = fakeScheduler();
      await start(direct, { fetch: vi.fn(answer) });
      direct.expectEndings({ release: 1 });

      const slow = fakeScheduler(() => answerAfter(16_000, "granted"));
      const text = (await startSlow(slow, { fetch: vi.fn(answer) })).text();
      await vi.advanceTimersByTimeAsync(1_000);
      await text;
      slow.expectEndings({ release: 1 });
      await settled();
      expect(mockRecord).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("when the body fails after the 200", async () => {
      const scheduler = fakeScheduler(() => answerAfter(16_000, "granted"));
      const broken = new Response(
        new ReadableStream({
          pull: (controller) => controller.error(new Error("reset")),
        }),
      );

      const res = await startSlow(scheduler, {
        fetch: vi.fn().mockResolvedValue(broken),
      });
      const text = res.text();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(JSON.parse(await text).error).toMatchObject({ code: 502 });
      scheduler.expectEndings({ release: 1 });
      await expectOneFreeRow(502, "reset");
    });
  });
});
