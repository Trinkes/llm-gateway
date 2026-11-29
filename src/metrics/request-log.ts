import type { Priority } from "../queue/priority";
import type { QueueOutcome } from "../queue/types";
import { kindInfo, type KindUnit } from "./request-kinds";

/** Status filter for the request log. */
export const REQUEST_STATUSES = [
  "success",
  "error",
  "client_error",
  "server_error",
] as const;
export type RequestStatusFilter = (typeof REQUEST_STATUSES)[number];

/** Cache filter for the request log. */
export const REQUEST_CACHE_KINDS = [
  "response",
  "prompt_read",
  "prompt_write",
  "none",
] as const;
export type RequestCacheFilter = (typeof REQUEST_CACHE_KINDS)[number];

/** `apiKeyId` value that selects traffic without a key (dashboard sessions). */
export const NO_API_KEY = "none";

export interface RequestFilters {
  start: number;
  end: number;
  provider?: string;
  model?: string;
  /** A key id, or NO_API_KEY for keyless traffic. */
  apiKeyId?: string;
  status?: RequestStatusFilter;
  cache?: RequestCacheFilter;
  /** [fork] W17: request kind (`request_metrics.method`). */
  kind?: string;
}

/** One request_metrics row as the dashboard reads it. */
export interface RequestLogRow {
  id: string;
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
  /** [fork] W17: image count for image rows, null otherwise. */
  units: number | null;
  /** [fork] W31: the call's gateway queue result; null without a queue. */
  queue_binding: string | null;
  queue_wait_ms: number | null;
  queue_priority: Priority | null;
  queue_outcome: QueueOutcome | null;
  /** [fork] W17: unit and label of `method`, attached after the query. */
  kind_unit: KindUnit;
  kind_label: string;
}

/** A request row plus the key and user it belongs to. */
export interface RequestDetail extends RequestLogRow {
  user_id: string | null;
  /** Null when the row has no key or the key was deleted. */
  key_name: string | null;
  key_prefix: string | null;
  key_status: string | null;
  /** Null for API-key traffic or a deleted user. */
  user_name: string | null;
  user_email: string | null;
}

/** Request count per provider + model + kind, for filter dropdowns. */
export interface RequestFacet {
  provider: string;
  model: string;
  /** [fork] W17 */
  kind: string;
  /** [fork] W17: unit and label of `kind`. */
  unit: KindUnit;
  label: string;
  requests: number;
}

/** [fork] W17: a raw row with its kind's unit and label (no extra query). */
export function withKindInfo<T extends { method: string }>(
  row: T,
): T & { kind_unit: KindUnit; kind_label: string } {
  const info = kindInfo(row.method);
  return { ...row, kind_unit: info.unit, kind_label: info.label };
}

export type RawRow = Omit<RequestLogRow, "kind_unit" | "kind_label">;

export const ROW_COLUMNS = `m.id, m.api_key_id, m.timestamp, m.provider, m.model, m.method,
  m.status_code, m.latency_ms, m.tokens_input, m.tokens_output, m.tokens_cached,
  m.tokens_cache_read, m.tokens_cache_write, m.cost_usd, m.error_message,
  m.cache_hit, m.ttft_ms, m.decode_ms, m.units,
  m.queue_binding, m.queue_wait_ms, m.queue_priority, m.queue_outcome`;

const STATUS_SQL: Record<RequestStatusFilter, string> = {
  success: "m.status_code < 400",
  error: "m.status_code >= 400",
  client_error: "m.status_code >= 400 AND m.status_code < 500",
  server_error: "m.status_code >= 500",
};

const CACHE_SQL: Record<RequestCacheFilter, string> = {
  response: "m.cache_hit = 1",
  prompt_read: "m.cache_hit = 0 AND COALESCE(m.tokens_cache_read, 0) > 0",
  prompt_write:
    "m.cache_hit = 0 AND COALESCE(m.tokens_cache_read, 0) = 0 AND COALESCE(m.tokens_cache_write, 0) > 0",
  none: "m.cache_hit = 0 AND COALESCE(m.tokens_cache_read, 0) = 0 AND COALESCE(m.tokens_cache_write, 0) = 0",
};

function isOneOf<T extends string>(
  values: readonly T[],
  value: string,
): value is T {
  return (values as readonly string[]).includes(value);
}

/**
 * Reads the optional status/cache/key/model filters from a query string.
 * Returns an error message for an unknown status or cache value.
 */
export function parseRequestFilters(
  query: (key: string) => string | undefined,
): Omit<RequestFilters, "start" | "end" | "provider"> | string {
  const status = query("status") || undefined;
  const cache = query("cache") || undefined;
  if (status !== undefined && !isOneOf(REQUEST_STATUSES, status)) {
    return `status must be one of ${REQUEST_STATUSES.join(", ")}`;
  }
  if (cache !== undefined && !isOneOf(REQUEST_CACHE_KINDS, cache)) {
    return `cache must be one of ${REQUEST_CACHE_KINDS.join(", ")}`;
  }
  return {
    status,
    cache,
    apiKeyId: query("apiKeyId") || undefined,
    model: query("model") || undefined,
    kind: query("kind") || undefined,
  };
}

function whereClause(
  organizationId: string,
  filters: RequestFilters,
): { sql: string; params: (string | number)[] } {
  const where = [
    "m.organization_id = ?",
    "m.timestamp >= ?",
    "m.timestamp < ?",
  ];
  const params: (string | number)[] = [
    organizationId,
    filters.start,
    filters.end,
  ];
  if (filters.provider) {
    where.push("m.provider = ?");
    params.push(filters.provider);
  }
  if (filters.model) {
    where.push("m.model = ?");
    params.push(filters.model);
  }
  if (filters.apiKeyId === NO_API_KEY) {
    where.push("m.api_key_id IS NULL");
  } else if (filters.apiKeyId) {
    where.push("m.api_key_id = ?");
    params.push(filters.apiKeyId);
  }
  if (filters.kind) {
    where.push("m.method = ?");
    params.push(filters.kind);
  }
  if (filters.status) where.push(STATUS_SQL[filters.status]);
  if (filters.cache) where.push(CACHE_SQL[filters.cache]);
  return { sql: where.join(" AND "), params };
}

/**
 * Newest-first page of request rows plus the total matching count.
 * Count and page go to D1 in one batch (one round trip).
 */
export async function listRequests(
  env: Env,
  organizationId: string,
  filters: RequestFilters,
  limit: number,
  offset: number,
): Promise<{ requests: RequestLogRow[]; total: number }> {
  const { sql, params } = whereClause(organizationId, filters);
  const [count, page] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(*) AS total FROM request_metrics m WHERE ${sql}`,
    ).bind(...params),
    env.DB.prepare(
      `SELECT ${ROW_COLUMNS} FROM request_metrics m WHERE ${sql}
       ORDER BY m.timestamp DESC, m.id DESC LIMIT ? OFFSET ?`,
    ).bind(...params, limit, offset),
  ]);
  return {
    requests: (page.results as unknown as RawRow[]).map(withKindInfo),
    total: (count.results[0] as { total: number }).total,
  };
}

/**
 * [fork] W11: the org's most recent request row (null when it has none), as a
 * statement for the caller's own `DB.batch`.
 */
export function latestRequestStatement(
  env: Env,
  organizationId: string,
): D1PreparedStatement {
  return env.DB.prepare(
    `SELECT ${ROW_COLUMNS} FROM request_metrics m
     WHERE m.organization_id = ?
     ORDER BY m.timestamp DESC, m.id DESC LIMIT 1`,
  ).bind(organizationId);
}

/** One request row with its key and user, or null if not in this org. */
export async function getRequest(
  env: Env,
  organizationId: string,
  id: string,
): Promise<RequestDetail | null> {
  const row = await env.DB.prepare(
    `SELECT ${ROW_COLUMNS}, m.user_id,
            k.name AS key_name, k.key_prefix, k.status AS key_status,
            u.name AS user_name, u.email AS user_email
     FROM request_metrics m
     LEFT JOIN api_keys k
       ON k.id = m.api_key_id AND k.organization_id = m.organization_id
     LEFT JOIN users u ON u.id = m.user_id
     WHERE m.organization_id = ? AND m.id = ?`,
  )
    .bind(organizationId, id)
    .first<Omit<RequestDetail, "kind_unit" | "kind_label">>();
  return row ? withKindInfo(row) : null;
}

/** Providers, models and kinds seen in [start, end), busiest first. */
export async function requestFacets(
  env: Env,
  organizationId: string,
  start: number,
  end: number,
): Promise<RequestFacet[]> {
  const { results } = await env.DB.prepare(
    `SELECT provider, model, method AS kind, COUNT(*) AS requests
     FROM request_metrics
     WHERE organization_id = ? AND timestamp >= ? AND timestamp < ?
     GROUP BY provider, model, method
     ORDER BY requests DESC, provider, model, method`,
  )
    .bind(organizationId, start, end)
    .all<{ provider: string; model: string; kind: string; requests: number }>();
  return results.map((f) => {
    const info = kindInfo(f.kind);
    return { ...f, unit: info.unit, label: info.label };
  });
}
