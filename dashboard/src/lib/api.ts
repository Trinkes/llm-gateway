import type { KindInfo, KindUnit, KindUsage } from "./requestKinds";

export interface ApiKeyView {
  id: string;
  name: string;
  keyPrefix: string;
  status: string;
  scopes: {
    providers?: string[];
    models?: string[];
    spendCapUsd?: number;
    ipAllowlist?: string[];
    defaultProvider?: string;
    /** [fork] W31: absent means normal. */
    priority?: Priority;
  };
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt: number | null;
  archivedAt: number | null;
  createdBy: string;
  endpoint?: string;
}

export interface TenantInfo {
  organizationId: string;
  isRoot: boolean;
  systemPrefix: string | null;
  customPrefix: string | null;
  basePath: string;
}

export interface ProviderView {
  provider: string;
  name: string;
  mode: string;
  configured: boolean;
  enabled: boolean;
  settings: Record<string, unknown>;
  keyCount: number;
  defaultModel?: string | null;
  updatedAt: number | null;
}

export interface CatalogProvider {
  provider: string;
  name: string;
  mode: string;
  needsKey: boolean;
  defaultModel: string | null;
}

export interface ProviderTestDetails {
  provider: string;
  method?: string;
  endpoint?: string;
  keyHint?: string;
  authHeader?: string;
  requestSnippet?: string;
  responseStatus?: number;
  responseSnippet?: string;
  latencyMs?: number;
  modelCount?: number;
  error?: string;
}

export interface ProviderTestResult {
  ok: boolean;
  status?: number | null;
  error?: string | null;
  modelCount?: number | null;
  details?: ProviderTestDetails | null;
}

export interface MemberView {
  id: string;
  userId: string;
  role: string;
  createdAt: number;
  name: string;
  email: string;
  image: string | null;
  self: boolean;
}

export interface InvitationView {
  id: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: number;
  inviterId: string;
  createdAt: number;
  expired: boolean;
}

export interface CostDay {
  /** Unix timestamp (seconds) at UTC midnight for the day. */
  day: number;
  cost_usd: number | null;
}

export interface UsageSummary {
  totalCostUsd: number | null;
  totalTokens?: number | null;
  requestCount?: number | null;
  [key: string]: unknown;
}

export interface AlertsView {
  daily: { limit: number | null; spent: number; ratio: number };
  monthly: { limit: number | null; spent: number; ratio: number };
  thresholdReached: string | null;
}

// [fork] W24: GET /api/metrics/kinds (mirrors src/metrics/kind-model-stats.ts).
export interface KindModelStat {
  kind: string;
  unit: KindUnit;
  label: string;
  provider: string;
  model: string;
  requests: number;
  errors: number;
  errorRate: number;
  /** Successful requests only; null without any. */
  p50Ms: number | null;
  p95Ms: number | null;
}

export interface LatencyStat {
  provider: string;
  /** [fork] W17: kind with its unit and label. */
  kind: string;
  unit: KindUnit;
  label: string;
  requests: number;
  p50: number;
  p95: number;
  p99: number;
  avg: number;
}

/** Streaming speed for one provider + model (GET /api/metrics/speed). */
export interface SpeedStat {
  provider: string;
  model: string;
  /** Successful streamed requests with a measured first output. */
  requests: number;
  ttftP50: number;
  ttftP95: number;
  /** Output tokens/s after the first token. */
  decodeTpsP50: number | null;
  decodeTpsP95: number | null;
  /** Uncached input tokens / TTFT (includes queue and network time). */
  prefillTpsP50: number | null;
}

/** Prompt-cache usage for one provider + model (GET /api/metrics/cache). */
export interface CacheUsageRow {
  provider: string;
  model: string;
  requests: number;
  /** Uncached input tokens only — cache read/write reported separately. */
  tokensInput: number;
  /** Provider prompt-cache hits, in tokens served from the cache. */
  tokensCacheRead: number;
  /** Provider prompt-cache writes (cache creation input tokens). */
  tokensCacheWrite: number;
  /** Requests with at least one prompt-cache hit. */
  promptCacheHits: number;
  promptCacheHitRate: number;
  /** Requests served from the proxy's own response cache. */
  responseCacheHits: number;
}

/** Usage totals for one API key (GET /api/metrics/keys). */
export interface KeyUsage {
  /** Null for traffic without a key (dashboard sessions). */
  apiKeyId: string | null;
  /** Null when the key was deleted or the row has no key. */
  name: string | null;
  keyPrefix: string | null;
  status: string | null;
  requests: number;
  errors: number;
  /** Uncached input tokens; cache reads are separate. */
  tokensInput: number;
  tokensOutput: number;
  tokensCacheRead: number;
  costUsd: number;
  latencyAvgMs: number;
  /** Unix seconds of the newest request in the window. */
  lastRequestAt: number;
  /** [fork] W17: requests per kind. */
  kinds: KeyKindUsage[];
}

/** [fork] W17: one kind's traffic for a key. */
export interface KeyKindUsage extends KindInfo {
  requests: number;
  units: number;
}

// [fork] W31: mirror src/queue/priority.ts and src/queue/types.ts.
export type Priority = "high" | "normal" | "low";
export type QueueOutcome = "granted" | "timeout" | "full" | "left" | "bypassed";

export interface RequestRow {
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
  tokens_cache_read?: number | null;
  tokens_cache_write?: number | null;
  cost_usd: number | null;
  error_message: string | null;
  cache_hit: number | null;
  /** Streamed requests only: time to first output, then decode duration. */
  ttft_ms?: number | null;
  decode_ms?: number | null;
  /** [fork] W17: count of the kind's own unit (images); null for token kinds. */
  units?: number | null;
  /** [fork] W31: the call's gateway queue result; null without a queue. */
  queue_binding?: string | null;
  queue_wait_ms?: number | null;
  queue_priority?: Priority | null;
  queue_outcome?: QueueOutcome | null;
  /** [fork] W17: unit and label of `method`, attached by the API. */
  kind_unit: KindUnit;
  kind_label: string;
}

// [fork] W11: GET /api/live snapshot (mirrors src/live/snapshot.ts).
export interface InferenceSnapshot {
  binding: string;
  sampledAt: number;
  version: string | null;
  slots: number | null;
  inFlight: number | null;
  queued: number | null;
  longestWaitS: number | null;
  kvUsageRatio: number | null;
  kvPoolPositions: number | null;
  kvReservedTokens: number | null;
  predictedTokensTotal: number | null;
  promptTokensTotal: number | null;
  cacheHitsTotal: number | null;
  cacheMissesTotal: number | null;
  cacheTokensSavedTotal: number | null;
  draftTokensTotal: number | null;
  draftAcceptedTotal: number | null;
  /** [fork] W32: seconds the kernel kept the server's GPU queues evicted. */
  gpuEvictedSecondsTotal: number | null;
  /** [fork] W32: prompt-cache entries dropped. */
  cacheEvictedTotal: number | null;
}

export interface HostSnapshot {
  binding: string;
  sampledAt: number;
  cpuIdleSecondsTotal: number | null;
  cpuSecondsTotal: number | null;
  memTotalBytes: number | null;
  memAvailableBytes: number | null;
  memMappedBytes: number | null;
  gpuBusyPercent: number | null;
  gpuMemUsedBytes: number | null;
  gpuMemTotalBytes: number | null;
  cpuTempC: number | null;
  gpuTempC: number | null;
  ssdTempC: number | null;
  gpuPowerW: number | null;
  /** [fork] W14: wall-meter watts; null when the plug reading is missing or stale. */
  wallPowerW: number | null;
  /** [fork] W26: seconds since the plug was read; null without a reading. */
  wallAgeS: number | null;
}

export interface LiveSnapshot {
  at: number;
  inference: InferenceSnapshot | null;
  host: HostSnapshot | null;
  lastRequest: RequestRow | null;
  /** Request throughput of the last 10 minutes, one point per 10 s (idle = 0). */
  throughput: ThroughputPoint[];
  /** [fork] W22: per-model busy time and stats over the same 10 minutes. */
  models: ModelActivity[];
  /** [fork] W24: calls sent upstream and not yet answered, oldest first. */
  inFlight: InFlightEntry[];
  /** [fork] W24: one status line per vpc provider. */
  backends: BackendStatus[];
  /** [fork] W31: queues with a live call; null when the scheduler is unreadable. */
  queues: Array<QueueSummary & { label: string }> | null;
}

// [fork] W24: in-flight calls and backend status (mirror src/live/in-flight.ts
// and src/live/backend-status.ts).
export interface InFlightEntry {
  id: string;
  provider: string;
  model: string;
  kind: string;
  label: string;
  /** The API key's name at the start; null when not known. */
  keyName: string | null;
  unit: KindUnit;
  /** Epoch ms. */
  startedAt: number;
  /** `queued` only while the gateway's scheduler holds the call back. */
  state: "running" | "queued";
  /** 0 unless queued; then the scheduler's 1-based place. */
  position: number;
  /** [fork] W31: null for a call that is not in the scheduler. */
  priority: Priority | null;
  effectivePriority: Priority | null;
  elapsedMs: number;
}

export interface LastError {
  /** Unix seconds. */
  timestamp: number;
  statusCode: number;
  kind: string;
  model: string;
  message: string | null;
}

export interface BackendStatus {
  provider: string;
  binding: string;
  health: "ok" | "down" | "unknown";
  /** Unix seconds; null when never checked. */
  checkedAt: number | null;
  activity: "idle" | "busy" | "queued";
  running: number;
  queued: number;
  longestMs: number | null;
  lastError: LastError | null;
}

// [fork] W22: per-model activity (mirrors src/live/model-activity.ts).
export interface BusyPoint {
  ts: number;
  /** Average requests running during the bucket. */
  busy: number;
  /** Peak 10 s value in the bucket; null for single 10 s buckets. */
  busyMax: number | null;
}

export interface ModelActivity {
  provider: string;
  /** Null for a provider with no requests in the range. */
  kind: string | null;
  unit: KindUnit;
  label: string;
  busy: BusyPoint[];
  requests: number;
  errors: number;
  latencyAvgMs: number | null;
  tokensInput: number;
  tokensOutput: number;
  units: number;
}

export interface ThroughputPoint {
  ts: number;
  decodeTps: number;
  prefillTps: number;
}

// [fork] W12: stored box history (mirrors src/live/sample-query.ts).
export interface InferenceAvg {
  slots: number | null;
  version: string | null;
  in_flight: number | null;
  queued: number | null;
  longest_wait_s: number | null;
  kv_usage_ratio: number | null;
  kv_reserved_tokens: number | null;
  cache_hit_ratio: number | null;
  cache_saved_tps: number | null;
  draft_accept_ratio: number | null;
  /** [fork] W32: amounts per bucket (summed, not averaged); null before migration 0013. */
  gpu_evicted_s: number | null;
  cache_evicted: number | null;
}

export interface HostAvg {
  cpu_busy_pct: number | null;
  mem_used_bytes: number | null;
  mem_total_bytes: number | null;
  /** Null for rows stored before migration 0007. */
  mem_in_use_bytes: number | null;
  gpu_busy_pct: number | null;
  gpu_mem_used_bytes: number | null;
  gpu_mem_total_bytes: number | null;
  cpu_temp_c: number | null;
  gpu_temp_c: number | null;
  ssd_temp_c: number | null;
  gpu_power_w: number | null;
  /** [fork] W14: null for rows stored before migration 0008 or without a plug reading. */
  wall_power_w: number | null;
}

export interface SeriesPoint<T> {
  ts: number;
  ok: 0 | 1;
  /** Raw rows ok in the bucket (10-minute rows only). */
  samples: number | null;
  avg: T;
  /** `*_max` columns without the suffix; empty for raw 10 s rows. */
  max: Partial<T>;
}

export interface ThroughputSeriesPoint {
  ts: number;
  decodeTps: number;
  prefillTps: number;
  decodeTpsMax: number | null;
  prefillTpsMax: number | null;
}

export interface Series<T> {
  binding: string;
  points: SeriesPoint<T>[];
}

export interface LiveHistory {
  from: number;
  to: number;
  bucketS: number;
  inference: Series<InferenceAvg> | null;
  host: Series<HostAvg> | null;
  throughput: ThroughputSeriesPoint[];
  /** [fork] W22: per-model busy time and stats over the range. */
  models: ModelActivity[];
}

/** [fork] W32: the box's GPU evictions while a request ran. */
export interface GpuEvicted {
  seconds: number;
  /** False when some samples are missing: `seconds` is then a minimum. */
  complete: boolean;
}

export interface SampleAt {
  /** The inference binding of the request's provider. */
  binding: string;
  /** Timestamp of the stored row that was picked. */
  ts: number;
  resolutionS: 10 | 600;
  inference: InferenceAvg | null;
  host: HostAvg | null;
  gpuEvicted: GpuEvicted | null;
}

/** A request row plus its key and user (GET /api/metrics/requests/:id). */
export interface RequestDetail extends RequestRow {
  user_id: string | null;
  /** Null when the row has no key or the key was deleted. */
  key_name: string | null;
  key_prefix: string | null;
  key_status: string | null;
  /** Null for API-key traffic or a deleted user. */
  user_name: string | null;
  user_email: string | null;
}

/** Requests per provider + model (GET /api/metrics/requests/facets). */
export interface RequestFacet {
  provider: string;
  model: string;
  /** [fork] W17 */
  kind: string;
  unit: KindUnit;
  label: string;
  requests: number;
}

/** One page of the request log (GET /api/metrics/requests). */
export interface RequestPage {
  requests: RequestRow[];
  total: number;
  limit: number;
  offset: number;
}

/** [fork] W24: one audit log entry (GET /api/audit). */
export interface AuditEntry {
  id: string;
  timestamp: number;
  action: string;
  resource_type: string;
  resource_id: string | null;
  user_id: string;
  /** Null when the user was deleted. */
  user_name: string | null;
  user_email: string | null;
  /** Parsed JSON, raw text when not JSON, or null. */
  details: unknown;
}

/** [fork] W24: one page of the audit log. */
export interface AuditPage {
  entries: AuditEntry[];
  total: number;
  limit: number;
  offset: number;
}

/** [fork] W24: entries per action + resource type + actor (GET /api/audit/facets). */
export interface AuditFacet {
  action: string;
  resource_type: string;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  entries: number;
}

/** One time bucket of a key's traffic. */
export interface KeySeriesPoint {
  /** Bucket start, unix seconds (UTC hour or day). */
  t: number;
  requests: number;
  errors: number;
  costUsd: number;
  /** [fork] W17: requests per kind in the bucket. */
  kinds: Record<string, number>;
}

/** Requests and cost per provider + model for one key. */
export interface KeyModelUsage {
  provider: string;
  model: string;
  requests: number;
  errors: number;
  costUsd: number;
  /** [fork] W17 */
  kind: string;
  unit: KindUnit;
  label: string;
}

/** One key's usage over a window (GET /api/metrics/keys/:id). */
export interface KeyDetailUsage {
  start: number;
  end: number;
  bucketSeconds: number;
  summary: {
    requests: number;
    errors: number;
    tokensInput: number;
    tokensOutput: number;
    tokensCacheRead: number;
    costUsd: number;
    latencyAvgMs: number | null;
    lastRequestAt: number | null;
    /** [fork] W17 */
    byKind: KindUsage[];
  };
  series: KeySeriesPoint[];
  models: KeyModelUsage[];
  /** All-time spend, the figure the spend cap is checked against. */
  lifetimeCostUsd: number;
}

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      (body &&
      typeof (body as { error?: { message?: string } }).error === "object"
        ? (body as { error: { message?: string } }).error?.message
        : (body as { error?: string })?.error) ||
      `Request failed (${res.status})`;
    throw new Error(message);
  }
  return body as T;
}

export async function apiGet<T>(path: string): Promise<T> {
  return parse<T>(await fetch(path, { credentials: "include" }));
}

export async function apiSend<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "include",
    headers:
      body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return parse<T>(res);
}

/** GET /api/live/history: stored box history for [from, to) in unix seconds. */
export function liveHistory(from: number, to: number): Promise<LiveHistory> {
  return apiGet<LiveHistory>(`/api/live/history?from=${from}&to=${to}`);
}

/** GET /api/live/at: the box state around one request, or null if none stored. */
export async function liveAt(requestId: string): Promise<SampleAt | null> {
  const body = await apiGet<{ sample: SampleAt | null }>(
    `/api/live/at?request=${encodeURIComponent(requestId)}`,
  );
  return body.sample;
}

// [fork] W31: the queues API (mirrors src/queue/settings.ts,
// src/queue/types.ts, src/metrics/queue-history.ts and src/api/queues.ts).
export interface QueueSettings {
  limit: number;
  maxWaiting: number;
  keepaliveWaitS: number;
  plainWaitS: number;
  levelUpS: number;
  holdS: number;
}

/** What is saved: `limit` and any optional field that was set. */
export type QueueInput = Pick<QueueSettings, "limit"> & Partial<QueueSettings>;

export interface ConfiguredQueue {
  binding: string;
  kind: string;
  /** Save time in ms. */
  revision: number;
  input: QueueInput;
  /** With defaults filled in. */
  settings: QueueSettings;
}

/** GET /api/queues */
export interface QueuesResponse {
  queues: Array<ConfiguredQueue & { allowed: boolean }>;
  /** Allowed bindings, even those without a provider. */
  bindings: Array<{ binding: string; providers: string[] }>;
  kinds: Array<KindInfo & { defaults: Omit<QueueSettings, "limit"> }>;
}

/** PUT /api/queues/:binding/:kind */
export interface PutQueueResponse {
  queue: ConfiguredQueue;
}

export interface QueueSummary {
  binding: string;
  kind: string;
  limit: number;
  running: number;
  waiting: number;
  held: number;
}

export interface SchedulerEntry {
  id: string;
  binding: string;
  kind: string;
  keyName: string | null;
  model: string;
  label: string;
  state: "running" | "waiting" | "held";
  priority: Priority;
  effectivePriority: Priority;
  /** 0 unless waiting, then 1-based. */
  position: number;
  arrivedAt: number;
  grantedAt: number | null;
}

export interface SchedulerState {
  queues: QueueSummary[];
  entries: SchedulerEntry[];
}

/** GET /api/queues/live; null when the scheduler cannot be read. */
export interface QueueLiveResponse {
  state: SchedulerState | null;
}

export interface QueueStats {
  calls: number;
  granted: number;
  timeout: number;
  full: number;
  left: number;
  bypassed: number;
  /** Granted calls only; null without any. */
  waitAvgMs: number | null;
  waitP95Ms: number | null;
}

/** GET /api/queues/:binding/:kind/history?from=&to= (unix seconds) */
export interface QueueHistory {
  start: number;
  end: number;
  bucketSeconds: number;
  totals: QueueStats;
  series: Array<QueueStats & { t: number }>;
  byPriority: Array<QueueStats & { priority: Priority }>;
  byKey: Array<
    QueueStats & { apiKeyId: string | null; keyName: string | null }
  >;
  /** Newest 10. */
  recent: RequestRow[];
}
