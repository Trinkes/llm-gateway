import type { InFlightCall } from "../live/in-flight";
import {
  throughputRowsBindings,
  throughputRowsSql,
  type ThroughputRequest,
} from "../live/throughput";
import type { Priority } from "../queue/priority";
import type { QueueOutcome } from "../queue/types";
import {
  createInFlightTable,
  endInFlight,
  listInFlight,
  startInFlight,
} from "./in-flight-store";
import { DurableObject } from "cloudflare:workers";

export interface BufferedMetric {
  organization_id: string;
  api_key_id: string | null;
  timestamp: number;
  provider: string;
  model: string;
  method: string;
  status_code: number;
  latency_ms: number;
  tokens_input: number | null;
  tokens_output: number | null;
  tokens_cached: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  cost_usd: number | null;
  error_message: string | null;
  cache_hit: number;
  ttft_ms: number | null;
  decode_ms: number | null;
  units?: number | null; // [fork] W17
  // [fork] W31: optional, an older Worker does not send them.
  queue_binding?: string | null;
  queue_wait_ms?: number | null;
  queue_priority?: Priority | null;
  queue_outcome?: QueueOutcome | null;
}

interface MetricRow {
  id: string;
  organization_id: string;
  api_key_id: string | null;
  timestamp: number;
  provider: string;
  model: string;
  method: string;
  status_code: number;
  latency_ms: number;
  tokens_input: number | null;
  tokens_output: number | null;
  tokens_cached: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  cost_usd: number | null;
  error_message: string | null;
  cache_hit: number;
  ttft_ms: number | null;
  decode_ms: number | null;
  units: number | null; // [fork] W17
  queue_binding: string | null; // [fork] W31
  queue_wait_ms: number | null;
  queue_priority: Priority | null;
  queue_outcome: QueueOutcome | null;
}

/** [fork] W24: what the Live snapshot reads from the buffer in one call. */
export interface BufferLiveState {
  rows: ThroughputRequest[];
  inFlight: InFlightCall[];
}

/** DO name of an organization's buffer shard (writers and readers must agree). */
export function metricsBufferName(organizationId: string): string {
  return `org:${organizationId}`;
}

const FLUSH_THRESHOLD = 200;
const FLUSH_ALARM_MS = 60_000;

/**
 * Phase 3.1 — per-tenant metrics buffer. Rows are written to DO SQLite storage
 * first (survives DO eviction) and flushed to D1 in batches to keep the hot
 * path cheap. One DO instance per tenant (named by organization id).
 */
export class MetricsBuffer extends DurableObject {
  private schemaReady = false;

  private ensureTable(): void {
    if (this.schemaReady) return;
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS metrics_buffer (
        id TEXT PRIMARY KEY,
        organization_id TEXT NOT NULL,
        api_key_id TEXT,
        timestamp INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        method TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        tokens_input INTEGER,
        tokens_output INTEGER,
        tokens_cached INTEGER,
        tokens_cache_read INTEGER,
        tokens_cache_write INTEGER,
        cost_usd REAL,
        error_message TEXT,
        cache_hit INTEGER NOT NULL DEFAULT 0,
        ttft_ms INTEGER,
        decode_ms INTEGER,
        units INTEGER,
        queue_binding TEXT,
        queue_wait_ms INTEGER,
        queue_priority TEXT,
        queue_outcome TEXT
      )`,
    );
    // In-place migration for DO shards created before the distinct cache
    // token columns existed (0004_cache_tokens.sql equivalent).
    const cols = this.ctx.storage.sql
      .exec("PRAGMA table_info(metrics_buffer)")
      .toArray() as unknown as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has("tokens_cache_read")) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE metrics_buffer ADD COLUMN tokens_cache_read INTEGER",
      );
    }
    if (!names.has("tokens_cache_write")) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE metrics_buffer ADD COLUMN tokens_cache_write INTEGER",
      );
    }
    // Same for shards created before the stream timing columns (0004).
    for (const col of ["ttft_ms", "decode_ms"]) {
      if (!names.has(col)) {
        this.ctx.storage.sql.exec(
          `ALTER TABLE metrics_buffer ADD COLUMN ${col} INTEGER`,
        );
      }
    }
    // [fork] W17: shards created before the units column.
    if (!names.has("units")) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE metrics_buffer ADD COLUMN units INTEGER",
      );
    }
    // [fork] W31: shards created before the queue columns; keeps their rows.
    const queueCols: Array<[string, string]> = [
      ["queue_binding", "TEXT"],
      ["queue_wait_ms", "INTEGER"],
      ["queue_priority", "TEXT"],
      ["queue_outcome", "TEXT"],
    ];
    for (const [col, type] of queueCols) {
      if (!names.has(col)) {
        this.ctx.storage.sql.exec(
          `ALTER TABLE metrics_buffer ADD COLUMN ${col} ${type}`,
        );
      }
    }
    createInFlightTable(this.ctx.storage.sql); // [fork] W24
    this.schemaReady = true;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/push")) {
      if (request.method !== "POST")
        return new Response("Method Not Allowed", { status: 405 });
      const body = (await request.json()) as {
        entries: BufferedMetric[];
        /** [fork] W24: in-flight calls these rows end. */
        ended?: string[];
      };
      const accepted = await this.push(body.entries ?? []);
      this.endCalls(body.ended ?? []);
      if (this.size() >= FLUSH_THRESHOLD) {
        await this.flush();
      }
      return Response.json({ accepted });
    }
    if (url.pathname.startsWith("/flush")) {
      const flushed = await this.flush();
      return Response.json({ flushed });
    }
    if (url.pathname.startsWith("/size")) {
      return Response.json({ size: this.size() });
    }
    return new Response("Not Found", { status: 404 });
  }

  async push(entries: BufferedMetric[]): Promise<number> {
    if (entries.length === 0) return 0;
    this.ensureTable();
    const sql = this.ctx.storage.sql;
    let accepted = 0;
    for (const e of entries) {
      sql.exec(
        `INSERT OR IGNORE INTO metrics_buffer
          (id, organization_id, api_key_id, timestamp, provider, model, method,
           status_code, latency_ms, tokens_input, tokens_output, tokens_cached,
           tokens_cache_read, tokens_cache_write,
           cost_usd, error_message, cache_hit, ttft_ms, decode_ms, units,
           queue_binding, queue_wait_ms, queue_priority, queue_outcome)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        e.organization_id.concat("_", String(Math.random())),
        e.organization_id,
        e.api_key_id,
        e.timestamp,
        e.provider,
        e.model,
        e.method,
        e.status_code,
        e.latency_ms,
        e.tokens_input,
        e.tokens_output,
        e.tokens_cached,
        e.tokens_cache_read,
        e.tokens_cache_write,
        e.cost_usd,
        e.error_message,
        e.cache_hit,
        e.ttft_ms ?? null,
        e.decode_ms ?? null,
        e.units ?? null,
        e.queue_binding ?? null,
        e.queue_wait_ms ?? null,
        e.queue_priority ?? null,
        e.queue_outcome ?? null,
      );
      accepted++;
    }
    if (accepted > 0 && (await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + FLUSH_ALARM_MS);
    }
    return accepted;
  }

  async flush(): Promise<number> {
    this.ensureTable();
    const rows = this.ctx.storage.sql
      .exec(
        `SELECT id, organization_id, api_key_id, timestamp, provider, model, method,
                status_code, latency_ms, tokens_input, tokens_output, tokens_cached,
                tokens_cache_read, tokens_cache_write,
                cost_usd, error_message, cache_hit, ttft_ms, decode_ms, units,
                queue_binding, queue_wait_ms, queue_priority, queue_outcome
         FROM metrics_buffer ORDER BY timestamp LIMIT 1000`,
      )
      .toArray() as unknown as Record<string, unknown>[];

    if (rows.length === 0) return 0;

    const batch: D1PreparedStatement[] = [];
    for (const r of rows) {
      batch.push(
        this.env.DB.prepare(
          `INSERT OR IGNORE INTO request_metrics
            (id, organization_id, user_id, api_key_id, timestamp, provider, model, method,
             status_code, latency_ms, tokens_input, tokens_output, tokens_cached,
             tokens_cache_read, tokens_cache_write,
             cost_usd, error_message, cache_hit, ttft_ms, decode_ms, units,
             queue_binding, queue_wait_ms, queue_priority, queue_outcome)
           VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          (r as unknown as MetricRow).id,
          (r as unknown as MetricRow).organization_id,
          (r as unknown as MetricRow).api_key_id,
          (r as unknown as MetricRow).timestamp,
          (r as unknown as MetricRow).provider,
          (r as unknown as MetricRow).model,
          (r as unknown as MetricRow).method,
          (r as unknown as MetricRow).status_code,
          (r as unknown as MetricRow).latency_ms,
          (r as unknown as MetricRow).tokens_input,
          (r as unknown as MetricRow).tokens_output,
          (r as unknown as MetricRow).tokens_cached,
          (r as unknown as MetricRow).tokens_cache_read,
          (r as unknown as MetricRow).tokens_cache_write,
          (r as unknown as MetricRow).cost_usd,
          (r as unknown as MetricRow).error_message,
          (r as unknown as MetricRow).cache_hit,
          (r as unknown as MetricRow).ttft_ms,
          (r as unknown as MetricRow).decode_ms,
          (r as unknown as MetricRow).units,
          (r as unknown as MetricRow).queue_binding,
          (r as unknown as MetricRow).queue_wait_ms,
          (r as unknown as MetricRow).queue_priority,
          (r as unknown as MetricRow).queue_outcome,
        ),
      );
    }
    await this.env.DB.batch(batch);

    const ids = rows.map((r) => (r as unknown as MetricRow).id);
    const sql = this.ctx.storage.sql;
    sql.exec(
      `DELETE FROM metrics_buffer WHERE id IN (${ids.map(() => "?").join(",")})`,
      ...ids,
    );
    return rows.length;
  }

  /**
   * Rows not yet flushed to D1, in the same shape as the Live page's
   * throughput read (RPC). Without this, a finished request stays invisible
   * to "now" for up to one flush interval.
   */
  throughputRows(
    orgId: string,
    providers: string[],
    from: number,
    to: number,
  ): ThroughputRequest[] {
    if (providers.length === 0) return [];
    this.ensureTable();
    return this.ctx.storage.sql
      .exec(
        throughputRowsSql("metrics_buffer", providers.length),
        ...throughputRowsBindings(orgId, providers, from, to),
      )
      .toArray() as unknown as ThroughputRequest[];
  }

  /** [fork] W24: register a call sent upstream (RPC, fire and forget). */
  startCall(call: InFlightCall): void {
    this.ensureTable();
    startInFlight(this.ctx.storage.sql, call, Date.now());
  }

  /** [fork] W24: the calls these request rows answered are over. */
  endCalls(ids: string[]): void {
    if (ids.length === 0) return;
    this.ensureTable();
    endInFlight(this.ctx.storage.sql, ids, Date.now());
  }

  /** [fork] W24: buffered throughput rows and the calls in flight (RPC). */
  liveState(
    orgId: string,
    providers: string[],
    from: number,
    to: number,
  ): BufferLiveState {
    this.ensureTable();
    return {
      rows: this.throughputRows(orgId, providers, from, to),
      inFlight: listInFlight(this.ctx.storage.sql, Date.now()),
    };
  }

  size(): number {
    try {
      this.ensureTable();
      const cursor = this.ctx.storage.sql.exec(
        "SELECT COUNT(*) AS n FROM metrics_buffer",
      );
      const row = cursor.next().value as { n: number } | undefined;
      return row?.n ?? 0;
    } catch {
      return 0;
    }
  }

  /**
   * Periodic flush so rows reach D1 even under sustained low traffic. Re-arms
   * itself as long as data remains.
   */
  async alarm(): Promise<void> {
    const flushed = await this.flush();
    if (flushed > 0 || this.size() > 0) {
      await this.ctx.storage.setAlarm(Date.now() + FLUSH_ALARM_MS);
    }
  }
}
