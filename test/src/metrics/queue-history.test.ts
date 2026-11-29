// [fork] W31: queue history over the real migrated schema.
import { applyRealSchema } from "../db/real-schema";
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { percentile } from "~/src/metrics/percentile";
import { queueHistory } from "~/src/metrics/queue-history";

const ORG = "org_qh";
const OTHER = "org_qh_other";
const BINDING = "BOX";
const KIND = "chat";
const FROM = 1_700_000_000 - (1_700_000_000 % 86400); // a UTC midnight
const TO = FROM + 6 * 3600;

interface Row {
  id: string;
  org?: string;
  binding?: string | null;
  kind?: string;
  ts?: number;
  outcome?: string | null;
  wait?: number | null;
  priority?: string | null;
  key?: string | null;
}

let seq = 0;

function insert(r: Row) {
  seq += 1;
  const hasBinding = r.binding !== null;
  return env.DB.prepare(
    `INSERT INTO request_metrics
       (id, organization_id, api_key_id, timestamp, provider, model, method,
        status_code, latency_ms, queue_binding, queue_wait_ms, queue_priority,
        queue_outcome)
     VALUES (?, ?, ?, ?, 'p', 'm', ?, 200, 5, ?, ?, ?, ?)`,
  ).bind(
    `${r.id}_${seq}`,
    r.org ?? ORG,
    r.key ?? null,
    r.ts ?? FROM + 100,
    r.kind ?? KIND,
    hasBinding ? (r.binding ?? BINDING) : null,
    r.wait === undefined ? null : r.wait,
    r.priority === undefined ? "normal" : r.priority,
    r.outcome === undefined ? "granted" : r.outcome,
  );
}

function seed(rows: Row[]) {
  return env.DB.batch(rows.map(insert));
}

function history(start = FROM, end = TO, e: Env = env) {
  return queueHistory(e, ORG, BINDING, KIND, start, end);
}

/** `n` granted calls waiting 1 s, 2 s, ... */
function waits(n: number): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    id: "w",
    wait: (i + 1) * 1000,
  }));
}

beforeAll(async () => {
  await applyRealSchema(env.DB);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u', 'U', 'u@x.test', 1, 0, 0)",
    ),
    ...[ORG, OTHER].map((id) =>
      env.DB.prepare(
        "INSERT INTO organizations (id, name, slug, createdAt) VALUES (?, ?, ?, 0)",
      ).bind(id, id, id),
    ),
  ]);
});

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM request_metrics"),
    env.DB.prepare("DELETE FROM api_keys"),
  ]);
});

describe("wait figures", () => {
  it("averages and takes the nearest-rank p95 of granted waits", async () => {
    await seed(waits(20));
    const { totals } = await history();
    expect(totals).toMatchObject({
      calls: 20,
      granted: 20,
      waitAvgMs: 10_500,
      waitP95Ms: 19_000,
    });
  });

  it.each([1, 2, 19, 20, 21, 100])(
    "matches percentile.ts for %i waits",
    async (n) => {
      await seed(waits(n));
      const sorted = waits(n).map((r) => r.wait as number);
      const { totals } = await history();
      expect(totals.waitP95Ms).toBe(percentile(sorted, 0.95));
    },
  );

  it("uses the only wait of a single granted call", async () => {
    await seed([{ id: "one", wait: 7_000 }]);
    const { totals } = await history();
    expect(totals).toMatchObject({ waitAvgMs: 7_000, waitP95Ms: 7_000 });
  });

  it("is null, not 0, without granted calls", async () => {
    await seed([{ id: "f", outcome: "full", wait: 5 }]);
    const { totals, series } = await history();
    expect(totals.waitAvgMs).toBeNull();
    expect(totals.waitP95Ms).toBeNull();
    expect(series[0].waitAvgMs).toBeNull();
  });

  it("counts every outcome but only granted waits count", async () => {
    await seed([
      { id: "g", wait: 2_000 },
      { id: "t", outcome: "timeout", wait: 90_000 },
      { id: "f", outcome: "full", wait: 0 },
      { id: "l", outcome: "left", wait: 50_000 },
      { id: "b", outcome: "bypassed", wait: 3 },
    ]);
    expect((await history()).totals).toEqual({
      calls: 5,
      granted: 1,
      timeout: 1,
      full: 1,
      left: 1,
      bypassed: 1,
      waitAvgMs: 2_000,
      waitP95Ms: 2_000,
    });
  });

  it("returns zeros with null waits and empty lists for no rows", async () => {
    expect(await history()).toEqual({
      start: FROM,
      end: TO,
      bucketSeconds: 3600,
      totals: {
        calls: 0,
        granted: 0,
        timeout: 0,
        full: 0,
        left: 0,
        bypassed: 0,
        waitAvgMs: null,
        waitP95Ms: null,
      },
      series: [],
      byPriority: [],
      byKey: [],
      recent: [],
    });
  });
});

describe("window and buckets", () => {
  it("counts a row at from and not one at to", async () => {
    await seed([
      { id: "a", ts: FROM, wait: 1 },
      { id: "b", ts: TO, wait: 1 },
      { id: "c", ts: FROM - 1, wait: 1 },
    ]);
    expect((await history()).totals.calls).toBe(1);
  });

  it("buckets by hour up to 48 h, by day beyond", async () => {
    await seed([
      { id: "a", ts: FROM + 10, wait: 1 },
      { id: "b", ts: FROM + 3599, wait: 1 },
      { id: "c", ts: FROM + 3600, wait: 1 },
    ]);
    const hourly = await history(FROM, FROM + 48 * 3600);
    expect(hourly.bucketSeconds).toBe(3600);
    expect(hourly.series.map((p) => [p.t, p.calls])).toEqual([
      [FROM, 2],
      [FROM + 3600, 1],
    ]);

    const daily = await history(FROM, FROM + 48 * 3600 + 1);
    expect(daily.bucketSeconds).toBe(86400);
    expect(daily.series.map((p) => [p.t, p.calls])).toEqual([[FROM, 3]]);
  });
});

describe("wait figures per group", () => {
  const H2 = FROM + 3600;

  // Uneven group sizes and overlapping waits, so ranks that ignore the group
  // give a different p95. The long timeout and the full row must not count.
  beforeEach(async () => {
    await seed([
      { id: "a1", ts: FROM + 1, priority: "high", key: "k1", wait: 1_000 },
      { id: "a2", ts: FROM + 2, priority: "high", key: "k1", wait: 3_000 },
      { id: "a3", ts: FROM + 3, priority: "normal", key: "k2", wait: 2_000 },
      { id: "a4", ts: FROM + 4, priority: "normal", key: "k2", wait: 4_000 },
      { id: "a5", ts: FROM + 5, priority: "normal", key: "k2", wait: 6_000 },
      {
        id: "a6",
        ts: FROM + 6,
        priority: "normal",
        key: "k2",
        outcome: "timeout",
        wait: 900_000,
      },
      { id: "b1", ts: H2 + 1, priority: "normal", key: "k1", wait: 10_000 },
      {
        id: "b2",
        ts: H2 + 2,
        priority: "low",
        key: null,
        outcome: "full",
        wait: 500_000,
      },
    ]);
  });

  const figures = (g: {
    calls: number;
    waitAvgMs: number | null;
    waitP95Ms: number | null;
  }) => [g.calls, g.waitAvgMs, g.waitP95Ms];

  it("gives each time bucket its own average and p95", async () => {
    const { series } = await history();
    expect(series.map((p) => [p.t, ...figures(p)])).toEqual([
      [FROM, 6, 3_200, 6_000],
      [H2, 2, 10_000, 10_000],
    ]);
  });

  it("gives each priority its own average and p95", async () => {
    const { byPriority } = await history();
    expect(byPriority.map((p) => [p.priority, ...figures(p)])).toEqual([
      ["high", 2, 2_000, 3_000],
      ["normal", 5, 5_500, 10_000],
      ["low", 1, null, null],
    ]);
  });

  it("gives each key its own average and p95", async () => {
    const { byKey } = await history();
    expect(byKey.map((k) => [k.apiKeyId, ...figures(k)])).toEqual([
      ["k2", 4, 4_000, 6_000],
      ["k1", 3, 4_667, 10_000],
      [null, 1, null, null],
    ]);
  });
});

describe("groups", () => {
  it("lists priorities highest first", async () => {
    await seed([
      { id: "l", priority: "low" },
      { id: "n", priority: "normal" },
      { id: "n2", priority: "normal" },
      { id: "h", priority: "high" },
    ]);
    expect(
      (await history()).byPriority.map((p) => [p.priority, p.calls]),
    ).toEqual([
      ["high", 1],
      ["normal", 2],
      ["low", 1],
    ]);
  });

  it("lists keys by calls, with current names and null for deleted keys", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO api_keys (id, organization_id, name, key_hash, key_prefix, created_by) VALUES ('k1', ?, 'Renamed', 'h1', 'p1', 'u')",
      ).bind(ORG),
      // Same id in another organization must not lend its name.
      env.DB.prepare(
        "INSERT INTO api_keys (id, organization_id, name, key_hash, key_prefix, created_by) VALUES ('k_other', ?, 'Secret', 'h2', 'p2', 'u')",
      ).bind(OTHER),
    ]);
    await seed([
      { id: "a", key: "k1" },
      { id: "b", key: "k_gone" },
      { id: "c", key: "k_gone" },
      { id: "d", key: "k_other" },
      { id: "e", key: null },
    ]);
    const { byKey } = await history();
    expect(byKey.map((k) => [k.apiKeyId, k.keyName, k.calls])).toEqual([
      ["k_gone", null, 2],
      ["k1", "Renamed", 1],
      ["k_other", null, 1],
      [null, null, 1],
    ]);
  });
});

describe("scope and recent calls", () => {
  it("leaves out other organizations, bindings, kinds and rows without a queue", async () => {
    await seed([
      { id: "mine", wait: 1 },
      { id: "o", org: OTHER },
      { id: "b", binding: "ELSE" },
      { id: "k", kind: "image" },
      { id: "n", binding: null, outcome: null, priority: null },
    ]);
    const h = await history();
    expect(h.totals.calls).toBe(1);
    expect(h.recent).toHaveLength(1);
  });

  it("returns the newest 10 first with every request field", async () => {
    await seed(
      Array.from({ length: 12 }, (_, i) => ({
        id: `r${i}`,
        ts: FROM + i,
        wait: i,
      })),
    );
    const { recent } = await history();
    expect(recent.map((r) => r.timestamp)).toEqual(
      Array.from({ length: 10 }, (_, i) => FROM + 11 - i),
    );
    expect(Object.keys(recent[0]).sort()).toEqual(
      [
        "id",
        "api_key_id",
        "timestamp",
        "provider",
        "model",
        "method",
        "status_code",
        "latency_ms",
        "tokens_input",
        "tokens_output",
        "tokens_cached",
        "tokens_cache_read",
        "tokens_cache_write",
        "cost_usd",
        "error_message",
        "cache_hit",
        "ttft_ms",
        "decode_ms",
        "units",
        "queue_binding",
        "queue_wait_ms",
        "queue_priority",
        "queue_outcome",
        "kind_unit",
        "kind_label",
      ].sort(),
    );
    expect(recent[0]).toMatchObject({
      queue_binding: BINDING,
      queue_outcome: "granted",
      queue_wait_ms: 11,
      kind_label: "Chat",
    });
  });
});

describe("queries", () => {
  /** Records every statement the history code prepares and batches. */
  function spy() {
    const prepared: Array<{ sql: string; params: unknown[] }> = [];
    let batches = 0;
    const db = {
      prepare(sql: string) {
        const stmt = env.DB.prepare(sql);
        return {
          bind(...params: unknown[]) {
            prepared.push({ sql, params });
            return stmt.bind(...params);
          },
        };
      },
      batch: (statements: D1PreparedStatement[]) => {
        batches += 1;
        return env.DB.batch(statements);
      },
    };
    return {
      e: { ...env, DB: db } as unknown as Env,
      prepared,
      batches: () => batches,
    };
  }

  it("makes one batch call", async () => {
    const s = spy();
    await history(FROM, TO, s.e);
    expect(s.batches()).toBe(1);
    expect(s.prepared).toHaveLength(5);
  });

  it("reads request_metrics through idx_metrics_queue_ts", async () => {
    const s = spy();
    await history(FROM, TO, s.e);
    for (const { sql, params } of s.prepared) {
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      const scan = results
        .map((r) => r.detail)
        .filter((d) => /^(SEARCH|SCAN) (request_metrics|m)\b/.test(d));
      expect(scan.length).toBeGreaterThan(0);
      for (const detail of scan) {
        expect(detail).toContain("idx_metrics_queue_ts");
      }
    }
  });
});
