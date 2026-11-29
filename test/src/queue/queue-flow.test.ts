// [fork] W31: the routes, `QueuedCall` and the real `RequestScheduler` together.
// Only the upstream backends and the unrelated services are fake. Nothing
// waits on real time: the clock and timers are fake, and every upstream reply
// is let go by the test.
import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestScheduler } from "~/src/durable/request-scheduler";
import { getProviderConfig } from "~/src/llm/credential-store";
import type { DecryptedProviderConfig } from "~/src/llm/credential-store";
import { checkRateLimits } from "~/src/llm/rate-limit";
import { getModelPricing } from "~/src/metrics/cost-tracker";
import type * as RequestLogger from "~/src/metrics/request-logger";
import { recordChatRequest } from "~/src/metrics/request-logger";
import type { Priority } from "~/src/queue/priority";
import { chatCompletionsV2 } from "~/src/requests/chat_completions_v2";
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

vi.mock("~/src/llm/response-cache", () => ({
  getCachedResponse: vi.fn().mockResolvedValue(null),
  putCachedResponse: vi.fn().mockResolvedValue(undefined),
  responseCacheKey: vi.fn().mockResolvedValue("cache-key"),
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

const IMAGE_PROVIDER: DecryptedProviderConfig = {
  id: "pcfg_image",
  provider: "image-box",
  name: "image-box",
  enabled: true,
  keys: [],
  settings: {
    baseUrl: "http://127.0.0.1:11436",
    transport: "vpc",
    vpcBinding: "IMAGEGEN",
  },
  updatedAt: 1,
};

const CHAT_PROVIDER: DecryptedProviderConfig = {
  id: "pcfg_chat",
  provider: "chat-box",
  name: "chat-box",
  enabled: true,
  keys: [],
  settings: {
    baseUrl: "http://127.0.0.1:11435",
    chatCompletionPath: "/v1/chat/completions",
    transport: "vpc",
    vpcBinding: "CHATBOX",
  },
  updatedAt: 1,
};

const PRICING = {
  provider: "image-box",
  model: "m",
  inputPer1m: 0,
  outputPer1m: 40,
  cacheReadPer1m: 0,
  cacheWritePer1m: 0,
};

const pending: Promise<unknown>[] = [];

/** A promise the test settles. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A backend whose calls end only when the test lets them. */
function controlledUpstream(makeReply: () => Response) {
  const replies: ((response: Response) => void)[] = [];
  let open = 0;
  let mostOpen = 0;
  const fetch = vi.fn(() => {
    const reply = deferred<Response>();
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    replies.push((response) => {
      open -= 1;
      reply.resolve(response);
    });
    return reply.promise;
  });
  return {
    fetch,
    mostOpen: () => mostOpen,
    finish: (index: number) => replies[index](makeReply()),
  };
}

const imageReply = () =>
  new Response(JSON.stringify({ created: 1, data: [{ b64_json: "AAAA" }] }), {
    headers: { "content-type": "application/json" },
  });

const chatReply = () =>
  new Response(
    JSON.stringify({
      id: "cmpl_1",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "hi" } }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    }),
    { headers: { "content-type": "application/json" } },
  );

function auth(name: string, priority: Priority): ApiKeyAuth {
  return {
    keyId: `key_${name}`,
    name,
    organizationId: "org_1",
    scopes: { priority },
    spendDisabledUntil: null,
  } as unknown as ApiKeyAuth;
}

/** The test's clock is `Date.now`, which is fake, in the object and here. */
async function drive(run: (scheduler: RequestScheduler) => Promise<void>) {
  vi.useRealTimers(); // Until inside the object.
  const ns = env.REQUEST_SCHEDULER;
  await runInDurableObject(
    ns.get(ns.idFromName("org:org_1")),
    async (real: RequestScheduler) => {
      vi.useFakeTimers();
      real.now = () => Date.now();
      try {
        await run(real);
      } finally {
        vi.useRealTimers();
      }
    },
  );
}

/** Let everything that needs no timer run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

describe("the priority queue, end to end", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tenant.settings = {
      "queue:IMAGEGEN:image": {
        revision: 1,
        limit: 1,
        holdS: 0,
        levelUpS: 900,
        maxWaiting: 10,
        keepaliveWaitS: 900,
        plainWaitS: 90,
      },
      "queue:CHATBOX:chat": {
        revision: 1,
        limit: 1,
        holdS: 0,
        levelUpS: 900,
        maxWaiting: 10,
        keepaliveWaitS: 900,
        plainWaitS: 90,
      },
    };
    vi.mocked(getProviderConfig).mockImplementation(
      async (_env, _org, provider) =>
        provider === "chat-box" ? CHAT_PROVIDER : IMAGE_PROVIDER,
    );
    vi.mocked(checkRateLimits).mockResolvedValue({ allowed: true });
    vi.mocked(getModelPricing).mockResolvedValue(PRICING);
    pending.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sends images by priority, one at a time, and sends chat at once", () =>
    drive(async (real) => {
      const image = controlledUpstream(imageReply);
      const chat = controlledUpstream(chatReply);
      const routeEnv = {
        VPC_BINDINGS: "IMAGEGEN:org_1,CHATBOX:org_1",
        IMAGEGEN: { fetch: image.fetch },
        CHATBOX: { fetch: chat.fetch },
        REQUEST_SCHEDULER: {
          idFromName: (name: string) => name,
          get: () => real,
        },
      } as unknown as Env;
      const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
      // A grace period far beyond the test, so each reply is the plain JSON.
      const timing = { graceMs: 3_600_000, heartbeatMs: 3_600_000 };

      const generate = (key: ApiKeyAuth) => {
        const settled = { done: false };
        const response = imageGenerationsV2({
          request: new Request("https://gw.test/v1/images/generations", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: "image-box/m",
              prompt: `from ${key.name}`,
            }),
          }),
          env: routeEnv,
          apiKeyAuth: key,
          ctx,
          timing,
        }).then(async (res) => {
          const body = await res.text();
          settled.done = true;
          return { status: res.status, body };
        });
        return { response, settled };
      };
      const states = () =>
        real.state().entries.map(({ id, label, state, keyName }) => ({
          id,
          label,
          state,
          keyName,
        }));
      const stateOf = (keyName: string) =>
        real.state().entries.find((e) => e.keyName === keyName)?.state;

      // One image runs; low, normal and high then wait, each checked in turn.
      const first = generate(auth("first", "high"));
      await flush();
      expect(stateOf("first")).toBe("running");
      expect(image.fetch).toHaveBeenCalledTimes(1);

      const low = generate(auth("low", "low"));
      await flush();
      expect(stateOf("low")).toBe("waiting");
      const normal = generate(auth("normal", "normal"));
      await flush();
      expect(stateOf("normal")).toBe("waiting");
      const high = generate(auth("high", "high"));
      await flush();
      expect(stateOf("high")).toBe("waiting");
      expect(image.fetch).toHaveBeenCalledTimes(1);

      // Chat has its own queue: it is sent while the image still runs.
      const chatCall = chatCompletionsV2({
        request: new Request("https://gw.test/v1/chat/completions", {
          method: "POST",
          body: JSON.stringify({
            model: "chat-box/m",
            messages: [{ role: "user", content: "hello" }],
          }),
        }),
        env: routeEnv,
        apiKeyAuth: auth("chatter", "normal"),
        ctx,
      }).then(async (res) => ({ status: res.status, body: await res.text() }));
      await flush();
      expect(chat.fetch).toHaveBeenCalledTimes(1);
      expect(stateOf("first")).toBe("running");
      expect(real.state().queues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            binding: "IMAGEGEN",
            kind: "image",
            running: 1,
            waiting: 3,
          }),
          expect.objectContaining({
            binding: "CHATBOX",
            kind: "chat",
            running: 1,
            waiting: 0,
          }),
        ]),
      );
      chat.finish(0);
      expect((await chatCall).status).toBe(200);

      // Finish each image; the next one in priority order is sent.
      const sentTo = () =>
        image.fetch.mock.calls.map(
          ([, init]) =>
            JSON.parse((init as unknown as RequestInit).body as string).prompt,
        );
      const done = [first, high, normal, low];
      const expectedPrompts = ["first", "high", "normal", "low"];
      for (const [index, call] of done.entries()) {
        await flush();
        expect(image.fetch).toHaveBeenCalledTimes(index + 1);
        expect(sentTo()).toEqual(
          expectedPrompts.slice(0, index + 1).map((n) => `from ${n}`),
        );
        expect(call.settled.done).toBe(false);
        await vi.advanceTimersByTimeAsync(1_000); // Each image takes 1 s.
        image.finish(index);
        expect((await call.response).status).toBe(200);
      }
      await flush();

      expect(image.mostOpen()).toBe(1);
      expect(states()).toEqual([]);
      expect(real.state().entries).toEqual([]);
      await Promise.all(pending);

      const queues = new Map(
        vi
          .mocked(recordChatRequest)
          .mock.calls.map(([, attempt]) => [attempt.apiKeyId, attempt.queue]),
      );
      for (const [name, priority] of [
        ["low", "low"],
        ["normal", "normal"],
        ["high", "high"],
      ] as const) {
        expect(queues.get(`key_${name}`)).toMatchObject({
          binding: "IMAGEGEN",
          priority,
          outcome: "granted",
        });
        expect(queues.get(`key_${name}`)!.waitMs).toBeGreaterThan(0);
      }
      expect(queues.get("key_first")).toMatchObject({
        binding: "IMAGEGEN",
        waitMs: 0,
        outcome: "granted",
      });
      expect(queues.get("key_chatter")).toMatchObject({
        binding: "CHATBOX",
        waitMs: 0,
        outcome: "granted",
      });
      expect(vi.mocked(recordChatRequest)).toHaveBeenCalledTimes(5);
      expect(vi.getTimerCount()).toBe(0);
    }));
});
