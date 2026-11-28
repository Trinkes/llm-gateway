import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { BufferedMetric } from "~/src/durable/metrics-buffer";

const ORG = "org_buffer_test";

function uniq(): string {
  return Math.random().toString(36).slice(2, 10);
}

function metric(overrides: Partial<BufferedMetric> = {}): BufferedMetric {
  return {
    organization_id: ORG,
    api_key_id: `key_${uniq()}`,
    timestamp: Math.floor(Date.now() / 1000),
    provider: "anthropic",
    model: "claude-sonnet-4",
    method: "chat",
    status_code: 200,
    latency_ms: 1234,
    tokens_input: 900,
    tokens_output: 100,
    tokens_cached: 3000,
    tokens_cache_read: 2500,
    tokens_cache_write: 500,
    cost_usd: 0.02,
    error_message: null,
    cache_hit: 0,
    ttft_ms: 150,
    decode_ms: 1_850,
    ...overrides,
  };
}

async function stub() {
  const id = env.METRICS_BUFFER.idFromName(uniq());
  return env.METRICS_BUFFER.get(id);
}

beforeAll(async () => {
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS request_metrics (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT, api_key_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, tokens_input INTEGER, tokens_output INTEGER, tokens_cached INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, cost_usd REAL, error_message TEXT, cache_hit INTEGER NOT NULL DEFAULT 0, ttft_ms INTEGER, decode_ms INTEGER, units INTEGER, queue_binding TEXT, queue_wait_ms INTEGER, queue_priority TEXT, queue_outcome TEXT);",
  );
});

beforeEach(async () => {
  await env.DB.exec(
    `DELETE FROM request_metrics WHERE organization_id = '${ORG}';`,
  );
});

describe("MetricsBuffer DO", () => {
  it("buffers rows and flushes distinct cache token columns to D1", async () => {
    const s = await stub();
    const pushRes = await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({ entries: [metric()] }),
    });
    expect(pushRes.ok).toBe(true);
    await s.fetch("http://internal/flush");

    const { results } = await env.DB.prepare(
      `SELECT * FROM request_metrics WHERE organization_id = ?`,
    )
      .bind(ORG)
      .all<Record<string, unknown>>();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      provider: "anthropic",
      model: "claude-sonnet-4",
      tokens_cached: 3000,
      tokens_cache_read: 2500,
      tokens_cache_write: 500,
      cache_hit: 0,
      user_id: null,
      ttft_ms: 150,
      decode_ms: 1_850,
    });
  });

  it("accepts rows with no cache activity (NULL cache columns)", async () => {
    const s = await stub();
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({
        entries: [
          metric({
            tokens_input: 10,
            tokens_output: 5,
            tokens_cached: null,
            tokens_cache_read: null,
            tokens_cache_write: null,
          }),
        ],
      }),
    });
    await s.fetch("http://internal/flush");

    const { results } = await env.DB.prepare(
      `SELECT * FROM request_metrics WHERE organization_id = ?`,
    )
      .bind(ORG)
      .all<Record<string, unknown>>();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      tokens_cached: null,
      tokens_cache_read: null,
      tokens_cache_write: null,
    });
  });

  it("adds timing columns to shards created before they existed", async () => {
    const s = await stub();
    await runInDurableObject(s, (_instance, state) => {
      state.storage.sql.exec(
        "CREATE TABLE metrics_buffer (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, api_key_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, tokens_input INTEGER, tokens_output INTEGER, tokens_cached INTEGER, cost_usd REAL, error_message TEXT, cache_hit INTEGER NOT NULL DEFAULT 0)",
      );
    });
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({ entries: [metric({ ttft_ms: 42 })] }),
    });
    await s.fetch("http://internal/flush");
    const row = await env.DB.prepare(
      `SELECT ttft_ms, decode_ms, tokens_cache_read FROM request_metrics WHERE organization_id = ?`,
    )
      .bind(ORG)
      .first();
    expect(row).toMatchObject({
      ttft_ms: 42,
      decode_ms: 1_850,
      tokens_cache_read: 2500,
    });
  });

  it("persists units through the buffer to D1", async () => {
    const s = await stub();
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({
        entries: [
          metric({ method: "image", units: 3, tokens_input: null }),
          metric({ method: "audio" }),
        ],
      }),
    });
    await s.fetch("http://internal/flush");
    const { results } = await env.DB.prepare(
      `SELECT method, units FROM request_metrics WHERE organization_id = ? ORDER BY method`,
    )
      .bind(ORG)
      .all();
    expect(results).toEqual([
      { method: "audio", units: null },
      { method: "image", units: 3 },
    ]);
  });

  it("adds the units column to shards created before it existed", async () => {
    const s = await stub();
    await runInDurableObject(s, (_instance, state) => {
      state.storage.sql.exec(
        "CREATE TABLE metrics_buffer (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, api_key_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, tokens_input INTEGER, tokens_output INTEGER, tokens_cached INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, cost_usd REAL, error_message TEXT, cache_hit INTEGER NOT NULL DEFAULT 0, ttft_ms INTEGER, decode_ms INTEGER)",
      );
    });
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({
        entries: [metric({ method: "image", units: 2 })],
      }),
    });
    await s.fetch("http://internal/flush");
    const row = await env.DB.prepare(
      `SELECT units FROM request_metrics WHERE organization_id = ?`,
    )
      .bind(ORG)
      .first();
    expect(row).toEqual({ units: 2 });
  });

  it("writes the queue fields through the buffer to D1", async () => {
    const s = await stub();
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({
        entries: [
          metric({
            queue_binding: "IMAGEGEN",
            queue_wait_ms: 0,
            queue_priority: "low",
            queue_outcome: "granted",
          }),
        ],
      }),
    });
    await s.fetch("http://internal/flush");
    const row = await env.DB.prepare(
      `SELECT queue_binding, queue_wait_ms, queue_priority, queue_outcome
       FROM request_metrics WHERE organization_id = ?`,
    )
      .bind(ORG)
      .first();
    expect(row).toEqual({
      queue_binding: "IMAGEGEN",
      queue_wait_ms: 0,
      queue_priority: "low",
      queue_outcome: "granted",
    });
  });

  it("writes NULL queue fields for rows from an older Worker", async () => {
    const s = await stub();
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({ entries: [metric()] }),
    });
    await s.fetch("http://internal/flush");
    const row = await env.DB.prepare(
      `SELECT queue_binding, queue_wait_ms, queue_priority, queue_outcome
       FROM request_metrics WHERE organization_id = ?`,
    )
      .bind(ORG)
      .first();
    expect(row).toEqual({
      queue_binding: null,
      queue_wait_ms: null,
      queue_priority: null,
      queue_outcome: null,
    });
  });

  it("adds the queue columns in place and keeps buffered rows", async () => {
    const s = await stub();
    await runInDurableObject(s, (_instance, state) => {
      state.storage.sql.exec(
        "CREATE TABLE metrics_buffer (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, api_key_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, tokens_input INTEGER, tokens_output INTEGER, tokens_cached INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, cost_usd REAL, error_message TEXT, cache_hit INTEGER NOT NULL DEFAULT 0, ttft_ms INTEGER, decode_ms INTEGER, units INTEGER)",
      );
      state.storage.sql.exec(
        `INSERT INTO metrics_buffer (id, organization_id, timestamp, provider, model, method, status_code, latency_ms)
         VALUES ('legacy_row', ?, 1000, 'local', 'm', 'chat', 200, 5)`,
        ORG,
      );
    });
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({
        entries: [metric({ queue_binding: "IMAGEGEN", queue_wait_ms: 7 })],
      }),
    });
    await s.fetch("http://internal/flush");
    const { results } = await env.DB.prepare(
      `SELECT id, queue_binding, queue_wait_ms FROM request_metrics
       WHERE organization_id = ? ORDER BY timestamp`,
    )
      .bind(ORG)
      .all();
    expect(results).toEqual([
      { id: "legacy_row", queue_binding: null, queue_wait_ms: null },
      expect.objectContaining({ queue_binding: "IMAGEGEN", queue_wait_ms: 7 }),
    ]);
  });

  it("stores NULL timings for rows pushed without them", async () => {
    const s = await stub();
    const legacy = metric() as Partial<BufferedMetric>;
    delete legacy.ttft_ms;
    delete legacy.decode_ms;
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({ entries: [legacy] }),
    });
    await s.fetch("http://internal/flush");
    const row = await env.DB.prepare(
      `SELECT ttft_ms, decode_ms FROM request_metrics WHERE organization_id = ?`,
    )
      .bind(ORG)
      .first();
    expect(row).toMatchObject({ ttft_ms: null, decode_ms: null });
  });

  it("reports buffer size via /size", async () => {
    const s = await stub();
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({ entries: [metric()] }),
    });
    const sizeRes = await s.fetch("http://internal/size");
    const body = (await sizeRes.json()) as { size: number };
    expect(body.size).toBeGreaterThanOrEqual(1);
    await s.fetch("http://internal/flush");
  });

  it("returns unflushed throughput rows for the org's providers, then none after a flush", async () => {
    const s = await stub();
    const now = Math.floor(Date.now() / 1000);
    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({
        entries: [
          metric({
            provider: "box",
            timestamp: now,
            latency_ms: 2000,
            tokens_input: 400,
            tokens_cache_read: 600,
            tokens_cache_write: 50,
          }),
          metric({ provider: "box", timestamp: now, status_code: 500 }),
          metric({ provider: "other", timestamp: now }),
          metric({ provider: "box", timestamp: now, organization_id: "org_x" }),
        ],
      }),
    });
    const pending = await s.throughputRows(ORG, ["box"], now - 60, now + 10);
    expect(pending.map((r) => r.status_code).sort()).toEqual([200, 500]);
    const ok = pending.find((r) => r.status_code === 200)!;
    expect(ok).toMatchObject({
      provider: "box",
      method: "chat",
      timestamp: now,
      latency_ms: 2000,
      ttft_ms: 150,
      decode_ms: 1_850,
      prefill_tokens: 450,
      tokens_output: 100,
    });
    expect(typeof ok.id).toBe("string");

    await s.fetch("http://internal/flush");
    expect(await s.throughputRows(ORG, ["box"], now - 60, now + 10)).toEqual(
      [],
    );
  });

  it("returns no throughput rows when no provider is given", async () => {
    const s = await stub();
    expect(await s.throughputRows(ORG, [], 0, 10)).toEqual([]);
  });
});

// [fork] W24: calls in flight.
describe("MetricsBuffer in-flight calls", () => {
  function call(id: string, startedAt = Date.now()) {
    return {
      id,
      provider: "local-m5-image",
      model: "qwen-image",
      kind: "image",
      label: "Image generation",
      keyName: "hermes",
      startedAt,
    };
  }

  it("lists a started call until the row that ends it is pushed", async () => {
    const s = await stub();
    await s.startCall(call("a"));
    await s.startCall(call("b"));
    let state = await s.liveState(ORG, [], 0, 10);
    expect(state.rows).toEqual([]);
    expect(state.inFlight.map((c) => c.id)).toEqual(["a", "b"]);
    expect(state.inFlight[0]).toMatchObject({
      provider: "local-m5-image",
      model: "qwen-image",
      kind: "image",
      label: "Image generation",
      keyName: "hermes",
    });

    await s.fetch("http://internal/push", {
      method: "POST",
      body: JSON.stringify({ entries: [metric()], ended: ["a"] }),
    });
    state = await s.liveState(ORG, [], 0, 10);
    expect(state.inFlight.map((c) => c.id)).toEqual(["b"]);
    await s.endCalls([]);
    await s.endCalls(["b"]);
    expect((await s.liveState(ORG, [], 0, 10)).inFlight).toEqual([]);
  });

  it("adds the key name to a table created before it, keeping its calls", async () => {
    const s = await stub();
    await runInDurableObject(s, async (_i, state) => {
      const { sql } = state.storage;
      sql.exec("DROP TABLE IF EXISTS in_flight");
      sql.exec(
        `CREATE TABLE in_flight (
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT '',
          label TEXT NOT NULL DEFAULT '',
          started_at INTEGER NOT NULL,
          ended_at INTEGER
        )`,
      );
      sql.exec(
        "INSERT INTO in_flight (id, started_at) VALUES ('old', ?)",
        Date.now() - 1_000,
      );
    });
    await s.startCall(call("new"));
    const { inFlight } = await s.liveState(ORG, [], 0, 10);
    expect(inFlight.map((c) => [c.id, c.keyName])).toEqual([
      ["old", null],
      ["new", "hermes"],
    ]);
  });

  it("ignores a start that arrives after its end", async () => {
    const s = await stub();
    await s.endCalls(["late"]);
    await s.startCall(call("late"));
    expect((await s.liveState(ORG, [], 0, 10)).inFlight).toEqual([]);
  });

  it("drops calls too old to still be running", async () => {
    const s = await stub();
    await s.startCall(call("lost", Date.now() - 16 * 60_000));
    await s.startCall(call("fresh"));
    const ids = (await s.liveState(ORG, [], 0, 10)).inFlight.map((c) => c.id);
    expect(ids).toEqual(["fresh"]);
    await runInDurableObject(s, async (_i, state) => {
      const rows = state.storage.sql
        .exec("SELECT id FROM in_flight")
        .toArray()
        .map((r) => r.id);
      expect(rows).toEqual(["fresh"]);
    });
  });

  it("returns buffered throughput rows with the calls", async () => {
    const s = await stub();
    const now = Math.floor(Date.now() / 1000);
    await s.push([metric({ provider: "box", timestamp: now })]);
    const state = await s.liveState(ORG, ["box"], now - 60, now + 10);
    expect(state.rows).toHaveLength(1);
  });
});
