// [fork] W24: Analytics breakdown per kind and model.
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import { metricsRouter } from "~/src/api/metrics";
import type { AppBindings } from "~/src/app";
import { kindModelStats } from "~/src/metrics/kind-model-stats";
import type { SessionAuth } from "~/src/types";

const ORG = "org_kind_model_stats";
const NOW = Math.floor(Date.now() / 1000);

function row(
  kind: string,
  latency_ms: number,
  status_code = 200,
  model = "m",
  provider = "p",
) {
  return { kind, latency_ms, status_code, model, provider };
}

describe("kindModelStats", () => {
  it("groups per kind, provider and model with error rate and percentiles", () => {
    const rows = [
      row("chat", 5, 502),
      row("chat", 100),
      row("chat", 200),
      row("chat", 300),
      row("image", 50_000, 200, "qwen-image", "img"),
      row("image", 75_000, 200, "qwen-image-edit", "img"),
      row("image", 600_000, 504, "qwen-image-edit", "img"),
      row("speech", 900, 500, "kokoro", "tts"),
    ];
    expect(kindModelStats(rows)).toEqual([
      {
        kind: "chat",
        unit: "tokens",
        label: "Chat",
        provider: "p",
        model: "m",
        requests: 4,
        errors: 1,
        errorRate: 0.25,
        p50Ms: 200,
        p95Ms: 300,
      },
      {
        kind: "image",
        unit: "images",
        label: "Image",
        provider: "img",
        model: "qwen-image-edit",
        requests: 2,
        errors: 1,
        errorRate: 0.5,
        p50Ms: 75_000,
        p95Ms: 75_000,
      },
      {
        kind: "image",
        unit: "images",
        label: "Image",
        provider: "img",
        model: "qwen-image",
        requests: 1,
        errors: 0,
        errorRate: 0,
        p50Ms: 50_000,
        p95Ms: 50_000,
      },
      {
        kind: "speech",
        unit: "characters", // [fork] W35
        label: "Speech",
        provider: "tts",
        model: "kokoro",
        requests: 1,
        errors: 1,
        errorRate: 1,
        p50Ms: null,
        p95Ms: null,
      },
    ]);
  });

  it("orders ties by kind, provider and model", () => {
    const keys = kindModelStats([
      row("speech", 1, 200, "b", "x"),
      row("chat", 1, 200, "b", "y"),
      row("chat", 1, 200, "b", "x"),
      row("chat", 1, 200, "a", "x"),
    ]).map((s) => `${s.kind}/${s.provider}/${s.model}`);
    expect(keys).toEqual(["chat/x/a", "chat/x/b", "chat/y/b", "speech/x/b"]);
    expect(kindModelStats([])).toEqual([]);
  });
});

describe("GET /api/metrics/kinds", () => {
  function app() {
    const a = new Hono<AppBindings>();
    a.use("*", async (c, next) => {
      c.set("session", { organizationId: ORG } as SessionAuth);
      await next();
    });
    a.route("/api/metrics", metricsRouter);
    return a;
  }

  beforeAll(async () => {
    await env.DB.exec(
      "CREATE TABLE IF NOT EXISTS request_metrics (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT, api_key_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, tokens_input INTEGER, tokens_output INTEGER, tokens_cached INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, cost_usd REAL, error_message TEXT, cache_hit INTEGER NOT NULL DEFAULT 0, ttft_ms INTEGER, decode_ms INTEGER, units INTEGER, queue_binding TEXT, queue_wait_ms INTEGER, queue_priority TEXT, queue_outcome TEXT);",
    );
    const insert = (
      id: string,
      ts: number,
      provider: string,
      kind: string,
      status: number,
      latency: number,
    ) =>
      env.DB.prepare(
        `INSERT OR REPLACE INTO request_metrics
           (id, organization_id, timestamp, provider, model, method,
            status_code, latency_ms, cache_hit)
         VALUES (?, ?, ?, ?, 'm', ?, ?, ?, 0)`,
      ).bind(id, ORG, ts, provider, kind, status, latency);
    await env.DB.batch([
      insert("kms_1", NOW - 60, "img", "image", 200, 50_000),
      insert("kms_2", NOW - 50, "img", "image", 504, 600_000),
      insert("kms_3", NOW - 40, "halogen", "chat", 200, 900),
      insert("kms_old", NOW - 7200, "halogen", "chat", 200, 1),
    ]);
  });

  it("returns the window's stats, optionally for one provider", async () => {
    const window = `start=${NOW - 3600}&end=${NOW + 60}`;
    const all = (await (
      await app().request(`/api/metrics/kinds?${window}`, {}, env)
    ).json()) as { kinds: Array<{ kind: string; requests: number }> };
    expect(all.kinds.map((k) => [k.kind, k.requests])).toEqual([
      ["image", 2],
      ["chat", 1],
    ]);
    const img = (await (
      await app().request(`/api/metrics/kinds?${window}&provider=img`, {}, env)
    ).json()) as { kinds: Array<{ kind: string; errorRate: number }> };
    expect(img.kinds).toHaveLength(1);
    expect(img.kinds[0].errorRate).toBe(0.5);
  });

  it("refuses an inverted range", async () => {
    const res = await app().request(
      `/api/metrics/kinds?start=${NOW}&end=${NOW - 1}`,
      {},
      env,
    );
    expect(res.status).toBe(400);
  });
});
