// [fork] W11: GET /api/live.
import halogenHealth from "../../fixtures/live/halogen-health.json?raw";
import halogenMetrics from "../../fixtures/live/halogen-metrics.txt?raw";
import nodeMetrics from "../../fixtures/live/node-exporter-metrics.txt?raw";
import { createBoxTables } from "../live/box-schema";
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { liveRouter } from "~/src/api/live";
import type { AppBindings } from "~/src/app";
import { createApp } from "~/src/app";
import { metricsBufferName } from "~/src/durable/metrics-buffer";
import type { LiveSnapshot } from "~/src/live/snapshot";
import type { SessionAuth } from "~/src/types";

const ORG = "org_live";
const NOW = Math.floor(Date.now() / 1000);

function upstream(routes: Record<string, string>) {
  return {
    fetch: vi.fn(async (url: string) => {
      const body = routes[new URL(url).pathname];
      return body === undefined
        ? new Response("not found", { status: 404 })
        : new Response(body);
    }),
  };
}

function down() {
  return { fetch: vi.fn().mockRejectedValue(new Error("tunnel down")) };
}

function app() {
  const a = new Hono<AppBindings>();
  a.use("*", async (c, next) => {
    c.set("session", { organizationId: ORG } as SessionAuth);
    await next();
  });
  a.route("/api/live", liveRouter);
  return a;
}

async function get(bindings: Record<string, unknown>) {
  const res = await app().request("/api/live", {}, {
    ...env,
    ...bindings,
  } as unknown as Env);
  return { res, body: (await res.json()) as { snapshot: LiveSnapshot } };
}

beforeAll(async () => {
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS request_metrics (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT, api_key_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, tokens_input INTEGER, tokens_output INTEGER, tokens_cached INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, cost_usd REAL, error_message TEXT, cache_hit INTEGER NOT NULL DEFAULT 0, ttft_ms INTEGER, decode_ms INTEGER, units INTEGER, queue_binding TEXT, queue_wait_ms INTEGER, queue_priority TEXT, queue_outcome TEXT);",
  );
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, emailVerified INTEGER NOT NULL, image TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);",
  );
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, key_prefix TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, expires_at INTEGER, spend_disabled_until INTEGER, status TEXT NOT NULL DEFAULT 'active', scopes TEXT NOT NULL DEFAULT '{}');",
  );
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS provider_configs (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, provider TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, config TEXT NOT NULL, UNIQUE(organization_id, provider));",
  );
  await env.DB.prepare(
    "INSERT OR REPLACE INTO provider_configs (id, organization_id, provider, config) VALUES (?, ?, 'local-m5', ?)",
  )
    .bind(
      `${ORG}-local-m5`,
      ORG,
      JSON.stringify({
        keys: [],
        settings: { transport: "vpc", vpcBinding: "HALOGEN" },
      }),
    )
    .run();
  await env.DB.exec("DROP TABLE IF EXISTS inference_samples");
  await env.DB.exec("DROP TABLE IF EXISTS host_samples");
  await createBoxTables(env.DB, [
    "inference_samples",
    "host_samples",
    "throughput_rollups",
    "model_activity_rollups",
  ]);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO request_metrics
         (id, organization_id, api_key_id, timestamp, provider, model, method,
          status_code, latency_ms, tokens_input, tokens_output, cost_usd, cache_hit,
          ttft_ms, decode_ms)
       VALUES (?, ?, NULL, ?, 'local-m5', 'qwen', 'chat', 200, 900, 29, 680, 0, 0, 448, 40000)`,
    ).bind("req_live_old", ORG, NOW - 60),
    env.DB.prepare(
      `INSERT INTO request_metrics
         (id, organization_id, api_key_id, timestamp, provider, model, method,
          status_code, latency_ms, tokens_input, tokens_output, cost_usd, cache_hit,
          ttft_ms, decode_ms)
       VALUES (?, ?, NULL, ?, 'local-m5', 'qwen', 'chat', 200, 900, 31, 700, 0, 0, 450, 41000)`,
    ).bind("req_live_new", ORG, NOW - 5),
  ]);
});

describe("GET /api/live", () => {
  it("returns a full snapshot", async () => {
    const { res, body } = await get({
      VPC_BINDINGS: `HALOGEN:${ORG}`,
      HOST_METRICS_BINDINGS: `BOXSTATS:${ORG}`,
      HALOGEN: upstream({
        "/health": halogenHealth,
        "/metrics": halogenMetrics,
      }),
      BOXSTATS: upstream({ "/metrics": nodeMetrics }),
    });
    expect(res.status).toBe(200);
    expect(body.snapshot.inference?.binding).toBe("HALOGEN");
    expect(body.snapshot.inference?.slots).not.toBeNull();
    expect(body.snapshot.host?.binding).toBe("BOXSTATS");
    expect(body.snapshot.host?.gpuTempC).not.toBeNull();
    expect(body.snapshot.lastRequest?.id).toBe("req_live_new");
    expect(body.snapshot.lastRequest?.ttft_ms).toBe(450);
    expect(body.snapshot.at).toBeGreaterThan(0);
    expect(body.snapshot.throughput).toHaveLength(60);
    expect(body.snapshot.inference!.sampledAt).toBeGreaterThan(0);
    expect(body.snapshot.host!.sampledAt).toBeGreaterThan(0);
  });

  it("carries 60 throughput points and still makes one D1 batch", async () => {
    const spy = vi.spyOn(env.DB, "batch");
    const { body } = await get({ VPC_BINDINGS: `HALOGEN:${ORG}` });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    const t = body.snapshot.throughput;
    expect(t).toHaveLength(60);
    expect(t[1].ts - t[0].ts).toBe(10);
    expect(Math.max(...t.map((p) => p.decodeTps))).toBeGreaterThan(0);
    expect(t.at(-1)!.ts).toBeGreaterThan(NOW - 10);
  });

  it("carries per-model activity for the org's vpc providers", async () => {
    const { body } = await get({ VPC_BINDINGS: `HALOGEN:${ORG}` });
    const [chat] = body.snapshot.models;
    expect(body.snapshot.models).toHaveLength(1);
    expect(chat).toMatchObject({
      provider: "local-m5",
      kind: "chat",
      unit: "tokens",
      label: "local-m5 · Chat",
      requests: 2,
      errors: 0,
      latencyAvgMs: 900,
      tokensOutput: 1380,
    });
    expect(chat.busy).toHaveLength(60);
    expect(chat.busy[1].ts - chat.busy[0].ts).toBe(10);
  });

  it("counts finished requests still waiting in the metrics buffer", async () => {
    const decodeTokens = (b: { snapshot: LiveSnapshot }) =>
      b.snapshot.throughput.reduce((s, p) => s + p.decodeTps * 10, 0);
    const requests = (b: { snapshot: LiveSnapshot }) =>
      b.snapshot.models.reduce((s, m) => s + m.requests, 0);
    const first = (await get({ VPC_BINDINGS: `HALOGEN:${ORG}` })).body;
    const before = decodeTokens(first);
    const requestsBefore = requests(first);

    const buffer = env.METRICS_BUFFER.get(
      env.METRICS_BUFFER.idFromName(metricsBufferName(ORG)),
    );
    await buffer.push([
      {
        organization_id: ORG,
        api_key_id: null,
        timestamp: NOW - 15,
        provider: "local-m5",
        model: "qwen",
        method: "chat",
        status_code: 200,
        latency_ms: 10_000,
        tokens_input: 100,
        tokens_output: 500,
        tokens_cached: null,
        tokens_cache_read: null,
        tokens_cache_write: null,
        cost_usd: 0,
        error_message: null,
        cache_hit: 0,
        ttft_ms: 1000,
        decode_ms: 9000,
      },
    ]);

    const second = (await get({ VPC_BINDINGS: `HALOGEN:${ORG}` })).body;
    const after = decodeTokens(second);
    expect(after - before).toBeCloseTo(500, 5);
    expect(requests(second) - requestsBefore).toBe(1);
    await buffer.flush();
  });

  // [fork] W24
  it("lists calls in flight and a status line per backend", async () => {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO request_metrics
         (id, organization_id, timestamp, provider, model, method, status_code,
          latency_ms, error_message, cache_hit)
       VALUES (?, ?, ?, 'local-m5', 'qwen', 'chat', 502, 10, 'tunnel down', 0)`,
    )
      .bind("req_live_error", ORG, NOW - 3000)
      .run();
    const buffer = env.METRICS_BUFFER.get(
      env.METRICS_BUFFER.idFromName(metricsBufferName(ORG)),
    );
    const startedAt = Date.now() - 5_000;
    await buffer.startCall({
      id: "call_live",
      provider: "local-m5",
      model: "qwen",
      kind: "chat",
      label: "Chat",
      keyName: "hermes",
      startedAt,
    });

    const { body } = await get({ VPC_BINDINGS: `HALOGEN:${ORG}` });
    const [call] = body.snapshot.inFlight;
    expect(body.snapshot.inFlight).toHaveLength(1);
    expect(call).toMatchObject({
      id: "call_live",
      keyName: "hermes",
      state: "running",
      position: 0,
      startedAt,
    });
    expect(call.elapsedMs).toBeGreaterThanOrEqual(5_000);
    expect(body.snapshot.backends).toEqual([
      {
        provider: "local-m5",
        binding: "HALOGEN",
        health: "unknown",
        checkedAt: null,
        activity: "busy",
        running: 1,
        queued: 0,
        longestMs: call.elapsedMs,
        lastError: {
          timestamp: NOW - 3000,
          statusCode: 502,
          kind: "chat",
          model: "qwen",
          message: "tunnel down",
        },
      },
    ]);
    await buffer.endCalls(["call_live"]);
  });

  // [fork] W31
  describe("gateway queue", () => {
    const entry = (over: Record<string, unknown>) => ({
      binding: "SDCPP",
      kind: "image",
      keyName: null,
      model: "qwen",
      label: "Image generation",
      state: "running",
      priority: "normal",
      effectivePriority: "normal",
      position: 0,
      arrivedAt: 0,
      grantedAt: 0,
      ...over,
    });

    function schedulerWith(state: () => Promise<unknown>) {
      return { idFromName: (n: string) => n, get: () => ({ state }) };
    }

    it("joins the scheduler's state to the calls and lists live queues", async () => {
      const buffer = env.METRICS_BUFFER.get(
        env.METRICS_BUFFER.idFromName(metricsBufferName(ORG)),
      );
      const startedAt = Date.now() - 5_000;
      for (const id of ["q_run", "q_wait"]) {
        await buffer.startCall({
          id,
          provider: "local-m5-image",
          model: "qwen",
          kind: "image",
          label: "Image generation",
          keyName: null,
          startedAt: id === "q_run" ? startedAt : startedAt + 1,
        });
      }
      const spy = vi.spyOn(env.DB, "batch");
      const { body } = await get({
        REQUEST_SCHEDULER: schedulerWith(async () => ({
          queues: [
            {
              binding: "SDCPP",
              kind: "image",
              limit: 1,
              running: 1,
              waiting: 1,
              held: 1,
            },
            {
              binding: "TTS",
              kind: "speech",
              limit: 2,
              running: 0,
              waiting: 0,
              held: 0,
            },
          ],
          entries: [
            entry({ id: "q_run", priority: "high", effectivePriority: "high" }),
            entry({
              id: "q_wait",
              state: "waiting",
              position: 1,
              priority: "low",
              effectivePriority: "normal",
            }),
            entry({ id: "q_held_only", state: "held" }),
          ],
        })),
      });
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
      expect(
        body.snapshot.inFlight.map((e) => [
          e.id,
          e.state,
          e.position,
          e.priority,
          e.effectivePriority,
        ]),
      ).toEqual([
        ["q_run", "running", 0, "high", "high"],
        ["q_wait", "queued", 1, "low", "normal"],
      ]);
      expect(body.snapshot.queues).toEqual([
        {
          binding: "SDCPP",
          kind: "image",
          label: "Image",
          limit: 1,
          running: 1,
          waiting: 1,
          held: 1,
        },
      ]);
      await buffer.endCalls(["q_run", "q_wait"]);
    });

    it("keeps everything else when the scheduler fails", async () => {
      const spy = vi.spyOn(env.DB, "batch");
      const { res, body } = await get({
        VPC_BINDINGS: `HALOGEN:${ORG}`,
        REQUEST_SCHEDULER: schedulerWith(async () => {
          throw new Error("scheduler down");
        }),
      });
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
      expect(res.status).toBe(200);
      expect(body.snapshot.queues).toBeNull();
      expect(body.snapshot.throughput).toHaveLength(60);
      expect(body.snapshot.lastRequest?.id).toBe("req_live_new");
    });

    it("has no queue lines when nothing is live, and null without the binding", async () => {
      const idle = await get({
        REQUEST_SCHEDULER: schedulerWith(async () => ({
          queues: [
            {
              binding: "SDCPP",
              kind: "image",
              limit: 1,
              running: 0,
              waiting: 0,
              held: 0,
            },
          ],
          entries: [],
        })),
      });
      expect(idle.body.snapshot.queues).toEqual([]);
      const missing = await get({ REQUEST_SCHEDULER: undefined });
      expect(missing.body.snapshot.queues).toBeNull();
    });
  });

  it("shows nothing in flight when the buffer is missing or fails", async () => {
    const missing = await get({
      VPC_BINDINGS: `HALOGEN:${ORG}`,
      METRICS_BUFFER: undefined,
    });
    expect(missing.body.snapshot.inFlight).toEqual([]);
    expect(missing.body.snapshot.backends[0].activity).toBe("idle");
    const failing = await get({
      VPC_BINDINGS: `HALOGEN:${ORG}`,
      METRICS_BUFFER: {
        idFromName: () => {
          throw new Error("no shard");
        },
      },
    });
    expect(failing.res.status).toBe(200);
    expect(failing.body.snapshot.inFlight).toEqual([]);
  });

  it("box down still answers 200", async () => {
    const { res, body } = await get({
      VPC_BINDINGS: `HALOGEN:${ORG}`,
      HOST_METRICS_BINDINGS: `BOXSTATS:${ORG}`,
      HALOGEN: down(),
      BOXSTATS: down(),
    });
    expect(res.status).toBe(200);
    expect(body.snapshot.inference).toBeNull();
    expect(body.snapshot.host).toBeNull();
    expect(body.snapshot.lastRequest?.id).toBe("req_live_new");
  });

  it("org without host access gets no host metrics", async () => {
    const box = upstream({ "/metrics": nodeMetrics });
    const { body } = await get({
      VPC_BINDINGS: "",
      HOST_METRICS_BINDINGS: "BOXSTATS:org_other",
      BOXSTATS: box,
    });
    expect(body.snapshot.host).toBeNull();
    expect(body.snapshot.inference).toBeNull();
    expect(box.fetch).not.toHaveBeenCalled();
  });

  it("an org with no requests gets lastRequest null", async () => {
    const res = await new Hono<AppBindings>()
      .use("*", async (c, next) => {
        c.set("session", { organizationId: "org_empty" } as SessionAuth);
        await next();
      })
      .route("/api/live", liveRouter)
      .request("/api/live", {}, env);
    const body = (await res.json()) as { snapshot: LiveSnapshot };
    expect(body.snapshot.lastRequest).toBeNull();
    expect(body.snapshot.throughput).toEqual([]);
    expect(body.snapshot.models).toEqual([]);
    expect(body.snapshot.backends).toEqual([]);
  });

  // [fork] W17: the last request's kind info lets the dashboard render by unit.
  async function lastOf(org: string) {
    const res = await new Hono<AppBindings>()
      .use("*", async (c, next) => {
        c.set("session", { organizationId: org } as SessionAuth);
        await next();
      })
      .route("/api/live", liveRouter)
      .request("/api/live", {}, env);
    return ((await res.json()) as { snapshot: LiveSnapshot }).snapshot;
  }

  async function insertKindRow(
    org: string,
    method: string,
    units: number | null,
  ) {
    await env.DB.prepare(
      `INSERT INTO request_metrics
         (id, organization_id, timestamp, provider, model, method, status_code,
          latency_ms, tokens_input, tokens_output, cost_usd, cache_hit, units)
       VALUES (?, ?, ?, 'local-m5', 'flux', ?, 200, 30000, NULL, NULL, 0, 0, ?)`,
    )
      .bind(`req_${org}`, org, NOW - 3, method, units)
      .run();
  }

  it("a last image request carries units and the images unit", async () => {
    await insertKindRow("org_live_image", "image", 2);
    const snap = await lastOf("org_live_image");
    expect(snap.lastRequest?.units).toBe(2);
    expect(snap.lastRequest?.method).toBe("image");
    expect(snap.lastRequest?.kind_unit).toBe("images");
    expect(snap.lastRequest?.kind_label).toBe("Image");
  });

  it("an unknown last kind has no unit and labels itself", async () => {
    await insertKindRow("org_live_audio", "audio", null);
    const snap = await lastOf("org_live_audio");
    expect(snap.lastRequest?.kind_unit).toBeNull();
    expect(snap.lastRequest?.kind_label).toBe("audio");
  });

  it("a chat last request has the tokens unit; no request has no kind", async () => {
    const { body } = await get({});
    expect(body.snapshot.lastRequest?.kind_unit).toBe("tokens");
    expect((await lastOf("org_empty")).lastRequest).toBeNull();
  });

  it("requires a session", async () => {
    const res = await createApp().request("/api/live", {}, env);
    expect(res.status).toBe(401);
  });
});

describe("GET /api/live/history", () => {
  const history = (query: string, bindings: object = {}) =>
    app().request(`/api/live/history${query}`, {}, {
      ...env,
      VPC_BINDINGS: `HALOGEN:${ORG}`,
      HALOGEN: upstream({}),
      ...bindings,
    } as unknown as Env);

  it("returns the history for a valid range", async () => {
    const res = await history("?from=1000&to=2000");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { from: number; bucketS: number };
    expect(body).toMatchObject({ from: 1000, bucketS: 10 });
  });

  it.each([
    ["missing to", "?from=1000"],
    ["missing from", "?to=1000"],
    ["non-integer", "?from=1.5&to=2000"],
    ["not a number", "?from=abc&to=2000"],
    ["from after to", "?from=2000&to=1000"],
    ["from equal to", "?from=2000&to=2000"],
    ["over 400 days", `?from=0&to=${500 * 86400}`],
  ])("rejects bad params: %s", async (_name, query) => {
    expect((await history(query)).status).toBe(400);
  });

  it("accepts exactly 400 days", async () => {
    expect((await history(`?from=0&to=${400 * 86400}`)).status).toBe(200);
  });
});

describe("GET /api/live/at", () => {
  const at = (query: string) =>
    app().request(`/api/live/at${query}`, {}, {
      ...env,
      VPC_BINDINGS: `HALOGEN:${ORG}`,
      HALOGEN: upstream({}),
    } as unknown as Env);

  it("uses the request start and the provider's binding", async () => {
    // Finished at NOW, 60 s latency -> started NOW - 60: the row near the
    // start must win over the one near the logged timestamp.
    await env.DB.prepare(
      `INSERT OR REPLACE INTO request_metrics
         (id, organization_id, timestamp, provider, model, method, status_code, latency_ms, cache_hit)
       VALUES ('req_long', ?, ?, 'local-m5', 'qwen', 'chat', 200, 60000, 0)`,
    )
      .bind(ORG, NOW)
      .run();
    const ts = Math.round((NOW - 60) / 10) * 10;
    await env.DB.prepare(
      "INSERT OR REPLACE INTO inference_samples (binding, resolution_s, ts, ok, in_flight) VALUES ('HALOGEN', 10, ?, 1, 3), ('HALOGEN', 10, ?, 1, 9)",
    )
      .bind(ts, Math.round(NOW / 10) * 10)
      .run();
    const res = await at("?request=req_long");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      sample: {
        resolutionS: number;
        ts: number;
        inference: { in_flight: number };
      };
    };
    expect(body.sample).toMatchObject({
      resolutionS: 10,
      ts,
      inference: { in_flight: 3 },
    });
  });

  it("is null for a request that went to a cloud provider", async () => {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO request_metrics
         (id, organization_id, timestamp, provider, model, method, status_code, latency_ms, cache_hit)
       VALUES ('req_cloud', ?, ?, 'openai', 'gpt', 'chat', 200, 100, 0)`,
    )
      .bind(ORG, NOW)
      .run();
    const res = await at("?request=req_cloud");
    expect(await res.json()).toEqual({ sample: null });
  });

  it("404s for an unknown request or another org's", async () => {
    expect((await at("?request=nope")).status).toBe(404);
    expect((await at("")).status).toBe(404);
    await env.DB.prepare(
      `INSERT OR REPLACE INTO request_metrics
         (id, organization_id, timestamp, provider, model, method, status_code, latency_ms, cache_hit)
       VALUES ('req_theirs', 'org_other', ?, 'local-m5', 'qwen', 'chat', 200, 100, 0)`,
    )
      .bind(NOW)
      .run();
    expect((await at("?request=req_theirs")).status).toBe(404);
  });
});
