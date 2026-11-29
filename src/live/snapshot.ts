// [fork] W11: one live snapshot of the self-hosted box for the dashboard.
// Raw counters and gauges only; the dashboard derives rates between polls.
import {
  metricsBufferName,
  type BufferLiveState,
  type MetricsBuffer,
} from "../durable/metrics-buffer";
import { readUpstreamHealth } from "../health/upstream-health";
import { kindInfo } from "../metrics/request-kinds";
import {
  latestRequestStatement,
  withKindInfo,
  type RequestLogRow,
} from "../metrics/request-log";
import { readSchedulerState } from "../queue/scheduler-client";
import type { QueueSummary, SchedulerState } from "../queue/types";
import {
  backendStatuses,
  LAST_ERROR_WINDOW_S,
  lastErrorsStatement,
  type BackendStatus,
} from "./backend-status";
import { inFlightEntries, type InFlightEntry } from "./in-flight";
import { modelActivity, type ModelActivity } from "./model-activity";
import {
  parsePrometheus,
  promSum,
  promValue,
  type PromSample,
} from "./prometheus";
import { vpcProviders, type VpcProvider } from "./provider-binding";
import {
  fetchLiveText,
  hostBinding,
  inferenceBinding,
  type LiveBinding,
} from "./sources";
import {
  mergeThroughputRows,
  spreadThroughput,
  throughputRowsStatement,
  type ThroughputPoint,
  type ThroughputRequest,
} from "./throughput";

export interface InferenceSnapshot {
  binding: string;
  /** When the counters were read (ms): rates must use this, not `LiveSnapshot.at`. */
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
  /** When the counters were read (ms): rates must use this, not `LiveSnapshot.at`. */
  sampledAt: number;
  cpuIdleSecondsTotal: number | null;
  cpuSecondsTotal: number | null;
  memTotalBytes: number | null;
  memAvailableBytes: number | null;
  /** File pages mapped into processes (model weights); MemAvailable counts them as reclaimable. */
  memMappedBytes: number | null;
  gpuBusyPercent: number | null;
  gpuMemUsedBytes: number | null;
  gpuMemTotalBytes: number | null;
  cpuTempC: number | null;
  gpuTempC: number | null;
  ssdTempC: number | null;
  gpuPowerW: number | null;
  /** [fork] W14: wall watts from the plug poller (textfile collector); null when down or stale. */
  wallPowerW: number | null;
  /** [fork] W26: seconds since the plug was read (box clock); null without a reading. */
  wallAgeS: number | null;
}

/** [fork] W14: a plug reading older than this (box clock) is treated as missing. */
export const WALL_MAX_AGE_S = 30;

/** Wall watts and their age when the poller's last read succeeded and is fresh on the box's own clock. */
function wallReading(
  m: PromSample[],
): Pick<HostSnapshot, "wallPowerW" | "wallAgeS"> {
  const missing = { wallPowerW: null, wallAgeS: null };
  const now = promValue(m, "node_time_seconds");
  const readAt = promValue(m, "kasa_plug_read_timestamp_seconds");
  if (promValue(m, "kasa_plug_up") !== 1 || now === null || readAt === null) {
    return missing;
  }
  const watts = promValue(m, "kasa_plug_power_watts");
  return watts !== null && now - readAt <= WALL_MAX_AGE_S
    ? { wallPowerW: watts, wallAgeS: Math.max(0, now - readAt) }
    : missing;
}

export interface LiveSnapshot {
  at: number;
  inference: InferenceSnapshot | null;
  host: HostSnapshot | null;
  lastRequest: RequestLogRow | null;
  /** Request throughput of the last 10 minutes, one point per 10 s (idle = 0). */
  throughput: ThroughputPoint[];
  /** [fork] W22: per-model busy time and stats over the same 10 minutes. */
  models: ModelActivity[];
  /** [fork] W24: every call sent upstream and not yet answered, oldest first. */
  inFlight: InFlightEntry[];
  /** [fork] W24: one status line per vpc provider. */
  backends: BackendStatus[];
  /** [fork] W31: queues with a running, waiting or held call; null when the scheduler is unreadable. */
  queues: Array<QueueSummary & { label: string }> | null;
}

/** [fork] W31: the queues that have a live call, with their kind's label. */
export function liveQueues(
  state: SchedulerState | null,
): LiveSnapshot["queues"] {
  return (
    state?.queues
      .filter((q) => q.running + q.waiting + q.held > 0)
      .map((q) => ({ ...q, label: kindInfo(q.kind).label })) ?? null
  );
}

const THROUGHPUT_WINDOW_S = 600;
const THROUGHPUT_BUCKET_S = 10;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseHealth(json: string | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const body: unknown = JSON.parse(json);
    return body && typeof body === "object"
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function healthVersion(health: Record<string, unknown>): string | null {
  const version = health.version;
  if (typeof version === "string") return version;
  if (version && typeof version === "object") {
    const api = (version as Record<string, unknown>).api;
    if (typeof api === "string") return api;
  }
  return null;
}

/** Map an inference server's `/health` JSON and `/metrics` text; null when both are missing. */
export function toInference(
  binding: string,
  healthJson: string | null,
  metricsText: string | null,
  sampledAt: number = Date.now(),
): InferenceSnapshot | null {
  if (healthJson === null && metricsText === null) return null;
  const h = parseHealth(healthJson);
  const m = parsePrometheus(metricsText ?? "");
  return {
    binding,
    sampledAt,
    version:
      healthVersion(h) ??
      m.find((x) => x.name === "halogen:build_info")?.labels.version ??
      null,
    slots: num(h.slots),
    inFlight: num(h.in_flight) ?? promValue(m, "llamacpp:requests_processing"),
    queued: num(h.queued) ?? promValue(m, "llamacpp:requests_deferred"),
    longestWaitS:
      num(h.longest_wait_s) ??
      promValue(m, "halogen:queue_wait_longest_seconds"),
    kvUsageRatio: promValue(m, "llamacpp:kv_cache_usage_ratio"),
    kvPoolPositions:
      num(h.kv_pool_positions) ?? promValue(m, "halogen:kv_pool_positions"),
    kvReservedTokens: promValue(m, "halogen:kv_pool_reserved_tokens"),
    predictedTokensTotal: promValue(m, "llamacpp:tokens_predicted_total"),
    promptTokensTotal: promValue(m, "llamacpp:prompt_tokens_total"),
    cacheHitsTotal: promValue(m, "halogen:cache_hits_total"),
    cacheMissesTotal: promValue(m, "halogen:cache_misses_total"),
    cacheTokensSavedTotal: promValue(
      m,
      "halogen:cache_prompt_tokens_saved_total",
    ),
    draftTokensTotal: promValue(m, "halogen:draft_tokens_total"),
    draftAcceptedTotal: promValue(m, "halogen:draft_tokens_accepted_total"),
    gpuEvictedSecondsTotal: promValue(
      m,
      "halogen:gpu_queues_evicted_seconds_total",
    ),
    cacheEvictedTotal: promValue(m, "halogen:cache_evicted_total"),
  };
}

/** hwmon chip label (e.g. a PCI path) → driver name (k10temp, amdgpu, nvme). */
function chipNames(m: PromSample[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of m) {
    if (s.name === "node_hwmon_chip_names" && s.labels.chip) {
      names.set(s.labels.chip, s.labels.chip_name ?? "");
    }
  }
  return names;
}

function hwmonValue(
  m: PromSample[],
  names: Map<string, string>,
  metric: string,
  driver: string,
  sensor: string,
): number | null {
  const hit = m.find(
    (s) =>
      s.name === metric &&
      s.labels.sensor === sensor &&
      names.get(s.labels.chip) === driver,
  );
  return hit?.value ?? null;
}

/** Map node_exporter `/metrics` text. GPU memory is GTT (shared system memory), not VRAM. */
export function toHost(
  binding: string,
  metricsText: string | null,
  sampledAt: number = Date.now(),
): HostSnapshot | null {
  if (metricsText === null) return null;
  const m = parsePrometheus(metricsText);
  const names = chipNames(m);
  const temp = (driver: string) =>
    hwmonValue(m, names, "node_hwmon_temp_celsius", driver, "temp1");
  return {
    binding,
    sampledAt,
    cpuIdleSecondsTotal: promSum(m, "node_cpu_seconds_total", { mode: "idle" }),
    cpuSecondsTotal: promSum(m, "node_cpu_seconds_total"),
    memTotalBytes: promValue(m, "node_memory_MemTotal_bytes"),
    memAvailableBytes: promValue(m, "node_memory_MemAvailable_bytes"),
    memMappedBytes: promValue(m, "node_memory_Mapped_bytes"),
    gpuBusyPercent: promValue(m, "node_drm_gpu_busy_percent"),
    gpuMemUsedBytes: promValue(m, "node_drm_memory_gtt_used_bytes"),
    gpuMemTotalBytes: promValue(m, "node_drm_memory_gtt_size_bytes"),
    cpuTempC: temp("k10temp"),
    gpuTempC: temp("amdgpu"),
    ssdTempC: temp("nvme"),
    gpuPowerW: hwmonValue(
      m,
      names,
      "node_hwmon_power_average_watt",
      "amdgpu",
      "power1",
    ),
    ...wallReading(m),
  };
}

interface Timed {
  text: string | null;
  at: number;
}

/** Fetch `path` and note when its body arrived, so each source has its own sample time. */
async function timedFetch(
  binding: LiveBinding | null,
  path: "/health" | "/metrics",
): Promise<Timed> {
  const text = binding ? await fetchLiveText(binding.fetcher, path) : null;
  return { text, at: Date.now() };
}

/**
 * The last request, the throughput series and each provider's last error, in
 * one D1 batch, plus the buffer's pending rows and in-flight calls in one DO
 * call. Throughput and errors are only for the org's vpc providers.
 */
async function readRequestLog(
  env: Env,
  organizationId: string,
  nowMs: number,
): Promise<{
  lastRequest: RequestLogRow | null;
  throughput: ThroughputPoint[];
  models: ModelActivity[];
  providers: VpcProvider[];
  lastErrors: unknown[];
  inFlight: InFlightEntry[];
  queues: LiveSnapshot["queues"];
}> {
  const to =
    (Math.floor(nowMs / 1000 / THROUGHPUT_BUCKET_S) + 1) * THROUGHPUT_BUCKET_S;
  const from = to - THROUGHPUT_WINDOW_S;
  const vpc = await vpcProviders(env, organizationId);
  const providers = vpc.map((p) => p.provider);
  const [[last, rows, errors], buffered, scheduler] = await Promise.all([
    env.DB.batch([
      latestRequestStatement(env, organizationId),
      ...(providers.length > 0
        ? [
            throughputRowsStatement(env, organizationId, providers, from, to),
            lastErrorsStatement(
              env,
              organizationId,
              providers,
              Math.floor(nowMs / 1000) - LAST_ERROR_WINDOW_S,
            ),
          ]
        : []),
    ]),
    bufferedLiveState(env, organizationId, providers, from, to),
    // [fork] W31: its own 2 s limit; null on any failure.
    readSchedulerState(env, organizationId),
  ]);
  const pending = buffered.rows;
  const raw = last.results[0] as unknown as
    Omit<RequestLogRow, "kind_unit" | "kind_label"> | undefined;
  const lastRequest = raw ? withKindInfo(raw) : null;
  const merged = rows
    ? mergeThroughputRows(
        rows.results as unknown as ThroughputRequest[],
        pending,
      )
    : [];
  return {
    lastRequest,
    throughput: rows
      ? spreadThroughput(merged, from, to, THROUGHPUT_BUCKET_S)
      : [],
    models: modelActivity(merged, providers, from, to, THROUGHPUT_BUCKET_S),
    providers: vpc,
    lastErrors: errors?.results ?? [],
    inFlight: inFlightEntries(buffered.inFlight, nowMs, scheduler),
    queues: liveQueues(scheduler),
  };
}

/**
 * Finished requests still in the org's MetricsBuffer (flushed to D1 only once
 * a minute) and the calls in flight ([fork] W24). Best effort: a missing
 * binding or failed call gives neither, so the series falls back to D1 alone.
 */
async function bufferedLiveState(
  env: Env,
  organizationId: string,
  providers: string[],
  from: number,
  to: number,
): Promise<BufferLiveState> {
  const ns = (env as { METRICS_BUFFER?: DurableObjectNamespace<MetricsBuffer> })
    .METRICS_BUFFER;
  if (!ns) return { rows: [], inFlight: [] };
  try {
    const stub = ns.get(ns.idFromName(metricsBufferName(organizationId)));
    return await stub.liveState(organizationId, providers, from, to);
  } catch (err) {
    console.error("MetricsBuffer live read failed", err);
    return { rows: [], inFlight: [] };
  }
}

/** Read every live source for `organizationId` in parallel (one D1 batch, no writes). */
export async function buildLiveSnapshot(
  env: Env,
  organizationId: string,
): Promise<LiveSnapshot> {
  const inference = inferenceBinding(env, organizationId);
  const host = hostBinding(env, organizationId);
  const [health, inferenceMetrics, hostMetrics, requestLog, upstreams] =
    await Promise.all([
      timedFetch(inference, "/health"),
      timedFetch(inference, "/metrics"),
      timedFetch(host, "/metrics"),
      readRequestLog(env, organizationId, Date.now()),
      readUpstreamHealth(env, organizationId),
    ]);
  const { providers, lastErrors, ...log } = requestLog;
  return {
    at: Date.now(),
    inference: inference
      ? toInference(
          inference.name,
          health.text,
          inferenceMetrics.text,
          inferenceMetrics.at,
        )
      : null,
    host: host ? toHost(host.name, hostMetrics.text, hostMetrics.at) : null,
    ...log,
    backends: backendStatuses(providers, upstreams, log.inFlight, lastErrors),
  };
}
