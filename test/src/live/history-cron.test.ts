// [fork] W12: cron keeps the sampler alive, rolls up and prunes daily.
import { createBoxTables } from "./box-schema";
import { env, runInDurableObject } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BOX_SAMPLER_NAME } from "~/src/durable/box-sampler";
import { pruneDue, runHistoryMaintenance } from "~/src/live/history-cron";
import { toInferenceRow } from "~/src/live/sample-row";
import { insertStatements } from "~/src/live/sample-store";

const e = env as unknown as Env;
const at = (hhmm: string) => Date.parse(`2026-11-24T${hhmm}:00Z`);
const DAY = "2026-11-24";
const MARKER = `live-history:pruned:${DAY}`;

function infRow(ts: number) {
  return { ...toInferenceRow("HALOGEN", ts, null, null), ok: 1 as const };
}

async function seed(ts: number) {
  await env.DB.batch(insertStatements(e, [infRow(ts)], []));
}

async function boxConfig() {
  await env.DB.prepare(
    "INSERT INTO provider_configs (id, organization_id, provider, config) VALUES ('c', 'org_a', 'box', ?)",
  )
    .bind(
      JSON.stringify({
        keys: [],
        settings: { transport: "vpc", vpcBinding: "HALOGEN" },
      }),
    )
    .run();
}

async function boxRequest(id: string, ts: number) {
  await env.DB.prepare(
    `INSERT INTO request_metrics
       (id, organization_id, timestamp, provider, model, method, status_code,
        latency_ms, tokens_input, tokens_output, cache_hit)
     VALUES (?, 'org_a', ?, 'box', 'm', 'chat', 200, 60000, 6000, 12000, 0)`,
  )
    .bind(id, ts)
    .run();
}

async function count(resolution: number): Promise<number> {
  const r = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM inference_samples WHERE resolution_s = ?",
  )
    .bind(resolution)
    .first<{ n: number }>();
  return r!.n;
}

beforeAll(async () => {
  await createBoxTables(env.DB, [
    "inference_samples",
    "host_samples",
    "throughput_rollups",
    "model_activity_rollups",
  ]);
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS request_metrics (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, user_id TEXT, api_key_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, tokens_input INTEGER, tokens_output INTEGER, tokens_cached INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, cost_usd REAL, error_message TEXT, cache_hit INTEGER NOT NULL DEFAULT 0, ttft_ms INTEGER, decode_ms INTEGER, units INTEGER, queue_binding TEXT, queue_wait_ms INTEGER, queue_priority TEXT, queue_outcome TEXT);",
  );
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS provider_configs (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, provider TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, config TEXT NOT NULL, UNIQUE(organization_id, provider));",
  );
});

beforeEach(async () => {
  await env.DB.exec("DELETE FROM inference_samples");
  await env.DB.exec("DELETE FROM throughput_rollups");
  await env.DB.exec("DELETE FROM request_metrics");
  await env.DB.exec("DELETE FROM provider_configs");
  await env.SESSION_CACHE.delete(MARKER);
  vi.restoreAllMocks();
});

describe("pruneDue", () => {
  it("is true from 03:00 UTC", () => {
    expect(pruneDue(at("02:59"))).toBe(false);
    expect(pruneDue(at("03:00"))).toBe(true);
    expect(pruneDue(at("23:59"))).toBe(true);
  });
});

describe("runHistoryMaintenance", () => {
  it("keeps sampler alive", async () => {
    await runHistoryMaintenance(e, at("12:00"));
    const stub = env.BOX_SAMPLER.get(
      env.BOX_SAMPLER.idFromName(BOX_SAMPLER_NAME),
    );
    const alarm = await runInDurableObject(stub, (_i, state) =>
      state.storage.getAlarm(),
    );
    expect(alarm).not.toBeNull();
  });

  it("rolls up every run", async () => {
    await seed(at("11:10") / 1000);
    await runHistoryMaintenance(e, at("12:00"));
    expect(await count(600)).toBe(1);
  });

  it("daily step recomputes 24 h of throughput, the 2 h window does not", async () => {
    await boxConfig();
    // Ends 02:01, 10 h before the run: outside the 2 h window.
    await boxRequest("old", at("02:01") / 1000);
    const withBinding = {
      ...env,
      VPC_BINDINGS: "HALOGEN:org_a",
    } as unknown as Env;
    const bucket = () =>
      env.DB.prepare(
        "SELECT requests FROM throughput_rollups WHERE organization_id = 'org_a' AND ts = ?",
      )
        .bind(at("02:00") / 1000)
        .first<{ requests: number }>();

    await env.SESSION_CACHE.put(MARKER, "1"); // daily step already done
    await runHistoryMaintenance(withBinding, at("12:00"));
    expect(await bucket()).toBeNull();

    await env.SESSION_CACHE.delete(MARKER);
    await runHistoryMaintenance(withBinding, at("12:00"));
    expect((await bucket())?.requests).toBe(1);
    expect(await env.SESSION_CACHE.get(MARKER)).not.toBeNull();
  });

  it("rolls up throughput every run", async () => {
    await boxConfig();
    await boxRequest("r1", at("11:25") / 1000);
    const withBinding = {
      ...env,
      VPC_BINDINGS: "HALOGEN:org_a",
    } as unknown as Env;
    await runHistoryMaintenance(withBinding, at("12:00"));
    const row = await env.DB.prepare(
      "SELECT requests FROM throughput_rollups WHERE organization_id = 'org_a' AND ts = ?",
    )
      .bind(at("11:20") / 1000)
      .first<{ requests: number }>();
    expect(row?.requests).toBe(1);
  });

  it("prunes once per day after 03:00 UTC", async () => {
    const old = at("12:00") / 1000 - 40 * 86_400;
    await seed(old);
    await runHistoryMaintenance(e, at("02:55"));
    expect(await count(10)).toBe(1);
    expect(await env.SESSION_CACHE.get(MARKER)).toBeNull();

    await runHistoryMaintenance(e, at("03:05"));
    expect(await count(10)).toBe(0);
    expect(await env.SESSION_CACHE.get(MARKER)).not.toBeNull();

    await seed(old);
    await runHistoryMaintenance(e, at("03:10"));
    expect(await count(10)).toBe(1);
  });

  it("does not set the marker when pruning fails", async () => {
    const failing = {
      ...env,
      DB: { batch: vi.fn().mockRejectedValue(new Error("d1 down")) },
    } as unknown as Env;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await runHistoryMaintenance(failing, at("03:05"));
    expect(await env.SESSION_CACHE.get(MARKER)).toBeNull();
    expect(error).toHaveBeenCalled();
  });

  it("isolates a synchronous throw", async () => {
    await seed(at("11:10") / 1000);
    const broken = {
      ...env,
      BOX_SAMPLER: {
        idFromName: () => {
          throw new Error("sync");
        },
      },
    } as unknown as Env;
    vi.spyOn(console, "error").mockImplementation(() => {});
    await runHistoryMaintenance(broken, at("12:00"));
    expect(await count(600)).toBe(1);
  });

  it("one failing step does not stop the others", async () => {
    await seed(at("11:10") / 1000);
    const broken = {
      ...env,
      BOX_SAMPLER: {
        idFromName: () => "x",
        get: () => ({
          ensureRunning: () => Promise.reject(new Error("do down")),
        }),
      },
    } as unknown as Env;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await runHistoryMaintenance(broken, at("12:00"));
    expect(await count(600)).toBe(1);
    expect(
      error.mock.calls.some((c) => String(c[0]).includes("ensureRunning")),
    ).toBe(true);
  });
});
