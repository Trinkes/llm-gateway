import requestQueue from "../../../migrations/0012_request_queue.sql?raw";
import { env } from "cloudflare:test";
import { describe, it, expect, beforeAll } from "vitest";

const ORG = "org_queue_migration";

/** Migration 0012's statements, comments removed, one per entry. */
const STATEMENTS = requestQueue
  .replace(/--.*$/gm, "")
  .split(";")
  .map((s) => s.replace(/\s+/g, " ").trim())
  .filter(Boolean);

describe("migration 0012", () => {
  beforeAll(async () => {
    // The table as it was before this migration (no queue columns).
    await env.DB.exec(
      "CREATE TABLE IF NOT EXISTS request_metrics_pre12 (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, method TEXT NOT NULL, status_code INTEGER NOT NULL, latency_ms INTEGER NOT NULL, units INTEGER);",
    );
    await env.DB.prepare(
      `INSERT INTO request_metrics_pre12
         (id, organization_id, timestamp, provider, model, method, status_code, latency_ms)
       VALUES ('old', ?, 1000, 'local', 'm', 'chat', 200, 10)`,
    )
      .bind(ORG)
      .run();
    for (const statement of STATEMENTS) {
      await env.DB.exec(
        statement.replaceAll("request_metrics", "request_metrics_pre12"),
      );
    }
  });

  it("leaves existing rows with NULL in all four columns", async () => {
    const row = await env.DB.prepare(
      `SELECT queue_binding, queue_wait_ms, queue_priority, queue_outcome
       FROM request_metrics_pre12 WHERE id = 'old'`,
    ).first();
    expect(row).toEqual({
      queue_binding: null,
      queue_wait_ms: null,
      queue_priority: null,
      queue_outcome: null,
    });
  });

  it("creates the partial history index", async () => {
    const row = await env.DB.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_metrics_queue_ts'",
    ).first<{ name: string; sql: string }>();
    expect(row?.name).toBe("idx_metrics_queue_ts");
    expect(row?.sql).toContain("WHERE queue_binding IS NOT NULL");
  });
});
