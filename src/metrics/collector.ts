import {
  metricsBufferName,
  type BufferedMetric,
} from "../durable/metrics-buffer";
import type { Priority } from "../queue/priority";
import type { QueueOutcome } from "../queue/types";
import { newUuid, nowSeconds } from "../utils/crypto";

export interface MetricDraft {
  organization_id: string;
  api_key_id?: string | null;
  timestamp?: number;
  provider: string;
  model: string;
  method: string;
  status_code: number;
  latency_ms: number;
  tokens_input?: number | null;
  tokens_output?: number | null;
  tokens_cached?: number | null;
  tokens_cache_read?: number | null;
  tokens_cache_write?: number | null;
  cost_usd?: number | null;
  error_message?: string | null;
  cache_hit?: number;
  ttft_ms?: number | null;
  decode_ms?: number | null;
  /** [fork] W17: count of the kind's own unit when it is not tokens. */
  units?: number | null;
  /** [fork] W31: what happened to the call in its gateway queue. */
  queue_binding?: string | null;
  queue_wait_ms?: number | null;
  queue_priority?: Priority | null;
  queue_outcome?: QueueOutcome | null;
  /** [fork] W24: the in-flight call this row ends (not stored in the row). */
  in_flight_id?: string | null;
}

function normalize(draft: MetricDraft): BufferedMetric {
  return {
    organization_id: draft.organization_id,
    api_key_id: draft.api_key_id ?? null,
    timestamp: draft.timestamp ?? nowSeconds(),
    provider: draft.provider,
    model: draft.model,
    method: draft.method,
    status_code: draft.status_code,
    latency_ms: draft.latency_ms,
    tokens_input: draft.tokens_input ?? null,
    tokens_output: draft.tokens_output ?? null,
    tokens_cached: draft.tokens_cached ?? null,
    tokens_cache_read: draft.tokens_cache_read ?? null,
    tokens_cache_write: draft.tokens_cache_write ?? null,
    cost_usd: draft.cost_usd ?? null,
    error_message: draft.error_message ?? null,
    cache_hit: draft.cache_hit ?? 0,
    ttft_ms: draft.ttft_ms ?? null,
    decode_ms: draft.decode_ms ?? null,
    units: draft.units ?? null,
    queue_binding: draft.queue_binding ?? null,
    queue_wait_ms: draft.queue_wait_ms ?? null,
    queue_priority: draft.queue_priority ?? null,
    queue_outcome: draft.queue_outcome ?? null,
  };
}

async function insertDirect(env: Env, row: BufferedMetric): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO request_metrics
      (id, organization_id, user_id, api_key_id, timestamp, provider, model, method,
       status_code, latency_ms, tokens_input, tokens_output, tokens_cached,
       tokens_cache_read, tokens_cache_write,
       cost_usd, error_message, cache_hit, ttft_ms, decode_ms, units,
       queue_binding, queue_wait_ms, queue_priority, queue_outcome)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      `${row.organization_id}_${newUuid().replace(/-/g, "")}`,
      row.organization_id,
      row.api_key_id,
      row.timestamp,
      row.provider,
      row.model,
      row.method,
      row.status_code,
      row.latency_ms,
      row.tokens_input,
      row.tokens_output,
      row.tokens_cached,
      row.tokens_cache_read,
      row.tokens_cache_write,
      row.cost_usd,
      row.error_message,
      row.cache_hit,
      row.ttft_ms,
      row.decode_ms,
      row.units,
      row.queue_binding,
      row.queue_wait_ms,
      row.queue_priority,
      row.queue_outcome,
    )
    .run();
}

/**
 * Persist one metric row via the per-tenant MetricsBuffer DO (survives
 * eviction, batched flush to D1). Falls back to a direct D1 insert when the
 * DO binding is missing or the push fails, so a metrics outage never breaks
 * the LLM path.
 */
export async function pushMetric(env: Env, draft: MetricDraft): Promise<void> {
  const row = normalize(draft);
  const buffer = (env as { METRICS_BUFFER?: DurableObjectNamespace })
    .METRICS_BUFFER;
  if (buffer) {
    try {
      const stub = buffer.get(
        buffer.idFromName(metricsBufferName(row.organization_id)),
      );
      const res = await stub.fetch("http://internal/push", {
        method: "POST",
        body: JSON.stringify({
          entries: [row],
          ...(draft.in_flight_id ? { ended: [draft.in_flight_id] } : {}),
        }),
      });
      if (!res.ok) throw new Error(`metrics buffer push failed: ${res.status}`);
      return;
    } catch (err) {
      console.error(
        "MetricsBuffer push failed, falling back to direct D1",
        err,
      );
    }
  }
  await insertDirect(env, row);
}

/** Direct D1 fallback used when a tenant has no DO shard mounted (tests/dev). */
export { insertDirect as pushMetricDirect };
