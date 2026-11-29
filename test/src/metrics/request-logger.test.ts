import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { metricsBufferName } from "~/src/durable/metrics-buffer";
import {
  abandonAttempt,
  recordChatRequest,
  startAttempt,
} from "~/src/metrics/request-logger";

// Direct-D1 path only: the MetricsBuffer DO round-trip is covered in
// durable/metrics-buffer.test.ts.
const envNoBuffer = { ...env, METRICS_BUFFER: undefined } as never;

const ORG = "org_req_logger";
const NOW = Math.floor(Date.now() / 1000);

function uniq(): string {
  return Math.random().toString(36).slice(2, 10);
}

function attempt(model = "gpt-4o") {
  return {
    organizationId: ORG,
    apiKeyId: `key_${uniq()}`,
    startedAt: Date.now() - 250,
    provider: "openai",
    model,
    method: "chat" as const,
  };
}

async function lastRow() {
  const { results } = await env.DB.prepare(
    `SELECT * FROM request_metrics WHERE organization_id = ?
     ORDER BY timestamp DESC LIMIT 1`,
  )
    .bind(ORG)
    .all<Record<string, unknown>>();
  return results[0];
}

beforeAll(async () => {
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS request_metrics (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT, api_key_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, tokens_input INTEGER, tokens_output INTEGER, tokens_cached INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, cost_usd REAL, error_message TEXT, cache_hit INTEGER NOT NULL DEFAULT 0, ttft_ms INTEGER, decode_ms INTEGER, units INTEGER, queue_binding TEXT, queue_wait_ms INTEGER, queue_priority TEXT, queue_outcome TEXT);",
  );
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS model_pricing (provider TEXT NOT NULL, model TEXT NOT NULL, input_per_1m REAL NOT NULL DEFAULT 0, output_per_1m REAL NOT NULL DEFAULT 0, cache_read_per_1m REAL NOT NULL DEFAULT 0, cache_write_per_1m REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (provider, model));",
  );
});

beforeEach(async () => {
  await env.DB.exec("DELETE FROM request_metrics;");
  await env.DB.exec("DELETE FROM model_pricing;");
});

describe("recordChatRequest", () => {
  it("stores the attempt's queue result in the direct D1 row", async () => {
    const a = {
      ...attempt(),
      queue: {
        binding: "IMAGEGEN",
        waitMs: 2500,
        priority: "low" as const,
        outcome: "granted" as const,
      },
    };
    await recordChatRequest(envNoBuffer, a, { statusCode: 200 });
    expect(await lastRow()).toMatchObject({
      queue_binding: "IMAGEGEN",
      queue_wait_ms: 2500,
      queue_priority: "low",
      queue_outcome: "granted",
    });
  });

  it("writes NULL queue columns without a queue result", async () => {
    await recordChatRequest(envNoBuffer, attempt(), { statusCode: 200 });
    expect(await lastRow()).toMatchObject({
      queue_binding: null,
      queue_wait_ms: null,
      queue_priority: null,
      queue_outcome: null,
    });
  });

  it("sends the queue fields to the metrics buffer", async () => {
    const bodies: unknown[] = [];
    const fake = {
      ...env,
      METRICS_BUFFER: {
        idFromName: (n: string) => n,
        get: () => ({
          fetch: async (_url: string, init: { body: string }) => {
            bodies.push(JSON.parse(init.body));
            return new Response("{}");
          },
        }),
      },
    } as never;
    await recordChatRequest(
      fake,
      {
        ...attempt(),
        queue: {
          binding: "IMAGEGEN",
          waitMs: 0,
          priority: "normal",
          outcome: "timeout",
        },
      },
      { statusCode: 503 },
    );
    await recordChatRequest(fake, attempt(), { statusCode: 200 });
    const [queued, plain] = (
      bodies as { entries: Record<string, unknown>[] }[]
    ).map((b) => b.entries[0]);
    expect(queued).toMatchObject({
      queue_binding: "IMAGEGEN",
      queue_wait_ms: 0,
      queue_priority: "normal",
      queue_outcome: "timeout",
    });
    expect(plain).toMatchObject({
      queue_binding: null,
      queue_wait_ms: null,
      queue_priority: null,
      queue_outcome: null,
    });
  });

  it("stores prompt-cache reads and writes as distinct columns plus their sum", async () => {
    await recordChatRequest(envNoBuffer, attempt(), {
      statusCode: 200,
      usage: { input: 700, output: 100, cacheRead: 2000, cacheWrite: 300 },
      costUsd: 0.01,
    });
    const row = await lastRow();
    expect(row).toMatchObject({
      provider: "openai",
      model: "gpt-4o",
      status_code: 200,
      tokens_input: 700,
      tokens_output: 100,
      tokens_cached: 2300,
      tokens_cache_read: 2000,
      tokens_cache_write: 300,
      cost_usd: 0.01,
      cache_hit: 0,
    });
  });

  it("leaves cache columns NULL when the provider reports no cache activity", async () => {
    await recordChatRequest(envNoBuffer, attempt(), {
      statusCode: 200,
      usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 },
      costUsd: null,
    });
    const row = await lastRow();
    expect(row).toMatchObject({
      tokens_cached: null,
      tokens_cache_read: null,
      tokens_cache_write: null,
    });
  });

  it("estimates cost from model_pricing including cache read/write rates", async () => {
    await env.DB.prepare(
      `INSERT INTO model_pricing (provider, model, input_per_1m, output_per_1m, cache_read_per_1m, cache_write_per_1m)
       VALUES ('openai', 'gpt-4o', 1, 2, 0.5, 1.25)`,
    ).run();
    // (1M*1 + 500K*2 + 100K*0.5 + 50K*1.25) / 1e6 = 2.1125
    await recordChatRequest(envNoBuffer, attempt(), {
      statusCode: 200,
      usage: {
        input: 1_000_000,
        output: 500_000,
        cacheRead: 100_000,
        cacheWrite: 50_000,
      },
      costUsd: null,
    });
    const row = await lastRow();
    expect(row.cost_usd).toBeCloseTo(2.1125, 6);
  });

  it("stores stream timings when given and NULL otherwise", async () => {
    await recordChatRequest(envNoBuffer, attempt(), {
      statusCode: 200,
      usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 },
      timings: { ttftMs: 120, decodeMs: 900 },
    });
    expect(await lastRow()).toMatchObject({ ttft_ms: 120, decode_ms: 900 });

    await env.DB.exec("DELETE FROM request_metrics;");
    await recordChatRequest(envNoBuffer, attempt(), {
      statusCode: 200,
      usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 },
    });
    expect(await lastRow()).toMatchObject({ ttft_ms: null, decode_ms: null });
  });

  it("stores the unit count and the kind for non-token kinds", async () => {
    await recordChatRequest(
      envNoBuffer,
      { ...attempt("z-image"), method: "image" },
      { statusCode: 200, costUsd: 0, units: 4 },
    );
    expect(await lastRow()).toMatchObject({ method: "image", units: 4 });
  });

  it("stores an unknown kind as given with NULL units", async () => {
    await recordChatRequest(
      envNoBuffer,
      { ...attempt("whisper"), method: "audio" },
      { statusCode: 200 },
    );
    expect(await lastRow()).toMatchObject({ method: "audio", units: null });
  });

  it("leaves units NULL for chat", async () => {
    await recordChatRequest(envNoBuffer, attempt(), { statusCode: 200 });
    expect(await lastRow()).toMatchObject({ method: "chat", units: null });
  });

  it("records errors without usage", async () => {
    await recordChatRequest(envNoBuffer, attempt(), {
      statusCode: 500,
      errorMessage: "upstream boom",
    });
    const row = await lastRow();
    expect(row).toMatchObject({
      status_code: 500,
      error_message: "upstream boom",
      tokens_input: null,
      tokens_output: null,
      tokens_cache_read: null,
    });
    expect(Number(row.latency_ms)).toBeGreaterThanOrEqual(0);
    expect(row.timestamp).toBeGreaterThan(NOW - 60);
  });
});

// [fork] W24: an attempt is in flight from its start until its row.
describe("startAttempt", () => {
  function waiter() {
    const pending: Promise<unknown>[] = [];
    return {
      ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p) },
      settle: () => Promise.all(pending),
    };
  }

  function buffer(org: string) {
    return env.METRICS_BUFFER.get(
      env.METRICS_BUFFER.idFromName(metricsBufferName(org)),
    );
  }

  async function inFlightIds(org: string) {
    const state = await buffer(org).liveState(org, [], 0, 1);
    return state.inFlight.map((c) => c.id);
  }

  it("keeps a zero wait and reads queue when recording, not at start", async () => {
    const w = waiter();
    const a = startAttempt(envNoBuffer, w.ctx, {
      organizationId: ORG,
      apiKeyId: null,
      apiKeyName: null,
      provider: "openai",
      model: "gpt-4o",
      method: "chat",
    });
    a.queue = {
      binding: "CHATGEN",
      waitMs: 0,
      priority: "high",
      outcome: "granted",
    };
    await w.settle();
    await recordChatRequest(envNoBuffer, a, { statusCode: 200 });
    expect(await lastRow()).toMatchObject({
      queue_binding: "CHATGEN",
      queue_wait_ms: 0,
      queue_priority: "high",
      queue_outcome: "granted",
    });
  });

  it("shows the call until its request row is recorded", async () => {
    const org = `org_inflight_${uniq()}`;
    const w = waiter();
    const a = startAttempt(
      env,
      w.ctx,
      {
        organizationId: org,
        apiKeyId: "key_hermes",
        apiKeyName: "hermes",
        provider: "local-m5-image",
        model: "qwen-image",
        method: "image",
      },
      "Image edit",
    );
    await w.settle();
    expect(a.startedAt).toBeGreaterThan(0);
    const [entry] = (await buffer(org).liveState(org, [], 0, 1)).inFlight;
    expect(entry).toMatchObject({
      id: a.inFlightId,
      kind: "image",
      label: "Image edit",
      keyName: "hermes",
      startedAt: a.startedAt,
    });
    await recordChatRequest(env, a, { statusCode: 200 });
    expect(await inFlightIds(org)).toEqual([]);
    await buffer(org).flush();
  });

  it("labels the call by its kind and ends it when abandoned", async () => {
    const org = `org_inflight_${uniq()}`;
    const w = waiter();
    const a = startAttempt(env, w.ctx, {
      organizationId: org,
      apiKeyId: null,
      apiKeyName: null,
      provider: "local-m5",
      model: "halogen",
      method: "chat",
    });
    await w.settle();
    const [entry] = (await buffer(org).liveState(org, [], 0, 1)).inFlight;
    expect(entry.label).toBe("Chat");
    expect(entry.keyName).toBeNull();
    abandonAttempt(env, w.ctx, a);
    await w.settle();
    expect(await inFlightIds(org)).toEqual([]);
    // An attempt made without startAttempt has nothing to end.
    abandonAttempt(env, w.ctx, attempt());
  });

  it("does nothing without a metrics buffer", async () => {
    const w = waiter();
    const a = startAttempt(envNoBuffer, w.ctx, {
      organizationId: ORG,
      apiKeyId: null,
      apiKeyName: null,
      provider: "openai",
      model: "gpt-4o",
      method: "chat",
    });
    abandonAttempt(envNoBuffer, w.ctx, a);
    expect(await w.settle()).toEqual([]);
  });

  it("logs a failed buffer call instead of throwing", async () => {
    const broken = {
      ...env,
      METRICS_BUFFER: {
        idFromName: () => {
          throw new Error("no shard");
        },
      },
    } as never;
    const w = waiter();
    startAttempt(broken, w.ctx, {
      organizationId: ORG,
      apiKeyId: null,
      apiKeyName: null,
      provider: "openai",
      model: "gpt-4o",
      method: "chat",
    });
    await expect(w.settle()).resolves.toEqual([undefined]);
  });
});
