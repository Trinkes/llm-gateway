// [fork] W12: turns the stored box history (GET /api/live/history) into the
// Live page's chart points and range summary.
import type {
  HostAvg,
  InferenceAvg,
  LiveHistory,
  Series,
  SeriesPoint,
} from "./api";
import { percentOf, type LivePoint } from "./liveSeries";
import { fillBuckets, type RangePreset } from "./timeRange";

export const LIVE_RANGES: readonly (RangePreset | "live")[] = [
  "live",
  "1h",
  "6h",
  "24h",
  "7d",
  "30d",
  "90d",
  "1y",
];

/** A stored-history chart point: host fields plus the throughput series. */
export interface HistoryPoint extends LivePoint {
  decodeTps: number | null;
  prefillTps: number | null;
}

const EMPTY_POINT = (t: number): HistoryPoint => ({
  t,
  decodeTps: null,
  prefillTps: null,
  activeRequests: null,
  queued: null,
  longestWaitS: null,
  kvPct: null,
  cacheHitPct: null,
  draftPct: null,
  cpuPercent: null,
  ramPct: null,
  gpuBusyPercent: null,
  gpuMemPct: null,
  cpuTempC: null,
  gpuTempC: null,
  ssdTempC: null,
  gpuPowerW: null,
  wallPowerW: null,
});

const pct = (v: number | null): number | null => (v === null ? null : v * 100);

function byTs<T>(series: Series<T> | null): Map<number, SeriesPoint<T>> {
  return new Map((series?.points ?? []).map((p) => [p.ts, p]));
}

/**
 * One point per bucket in [from, to). Buckets with no stored row are all-null
 * so charts break at gaps; a stored throughput of 0 stays 0 (idle).
 */
export function historyPoints(h: LiveHistory): HistoryPoint[] {
  const inference = byTs(h.inference);
  const host = byTs(h.host);
  const throughput = new Map(
    h.throughput.map((p) => [Math.floor(p.ts / h.bucketS) * h.bucketS, p]),
  );
  const stored: HistoryPoint[] = [];
  const stamps = new Set([
    ...inference.keys(),
    ...host.keys(),
    ...throughput.keys(),
  ]);
  for (const ts of stamps) {
    const inf = inference.get(ts);
    const infAvg = inf?.avg;
    const hostAvg = host.get(ts)?.avg;
    const tp = throughput.get(ts);
    stored.push({
      t: ts,
      decodeTps: tp?.decodeTps ?? null,
      prefillTps: tp?.prefillTps ?? null,
      activeRequests: infAvg?.in_flight ?? null,
      queued: infAvg?.queued ?? null,
      // Peak, not average: a 10-minute rollup's mean wait hides a long one.
      longestWaitS: inf?.max.longest_wait_s ?? infAvg?.longest_wait_s ?? null,
      kvPct: pct(infAvg?.kv_usage_ratio ?? null),
      cacheHitPct: pct(infAvg?.cache_hit_ratio ?? null),
      draftPct: pct(infAvg?.draft_accept_ratio ?? null),
      cpuPercent: hostAvg?.cpu_busy_pct ?? null,
      ramPct: percentOf(hostAvg?.mem_in_use_bytes, hostAvg?.mem_total_bytes),
      gpuBusyPercent: hostAvg?.gpu_busy_pct ?? null,
      gpuMemPct: percentOf(
        hostAvg?.gpu_mem_used_bytes,
        hostAvg?.gpu_mem_total_bytes,
      ),
      cpuTempC: hostAvg?.cpu_temp_c ?? null,
      gpuTempC: hostAvg?.gpu_temp_c ?? null,
      ssdTempC: hostAvg?.ssd_temp_c ?? null,
      gpuPowerW: hostAvg?.gpu_power_w ?? null,
      wallPowerW: hostAvg?.wall_power_w ?? null,
    });
  }
  return fillBuckets(stored, h.from, h.to, h.bucketS, EMPTY_POINT).map((p) => ({
    ...p,
    t: p.t * 1000,
  }));
}

export interface RangeSummary {
  avgDecodeTps: number | null;
  peakDecodeTps: number | null;
  avgPrefillTps: number | null;
  peakPrefillTps: number | null;
  peakActiveRequests: number | null;
  peakQueued: number | null;
  peakLongestWaitS: number | null;
  avgKvPct: number | null;
  peakKvPct: number | null;
  avgCacheHitPct: number | null;
  avgDraftPct: number | null;
  peakCpuPct: number | null;
  peakGpuPct: number | null;
  peakGpuMemBytes: number | null;
  /** Highest per-bucket used / total GPU memory, in percent. */
  peakGpuMemPct: number | null;
  peakRamBytes: number | null;
  /** Highest per-bucket in-use (incl. model files) / total RAM, in percent. */
  peakRamPct: number | null;
  peakCpuTempC: number | null;
  peakGpuTempC: number | null;
  peakSsdTempC: number | null;
  peakApuW: number | null;
  /** [fork] W14: highest wall-meter watts (bucket max when stored). */
  peakWallW: number | null;
}

function mean(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => x != null);
  return v.length === 0 ? null : v.reduce((a, b) => a + b, 0) / v.length;
}

function peak(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => x != null);
  return v.length === 0 ? null : Math.max(...v);
}

/** Peak of a column: the bucket's max when stored, else its average. */
function peakOf<T, K extends keyof T & string>(
  series: Series<T> | null,
  key: K,
): number | null {
  return peak(
    (series?.points ?? []).map(
      (p) => (p.max[key] ?? p.avg[key]) as number | null,
    ),
  );
}

/**
 * Highest per-bucket share of `used` (its max when stored, else its avg) in
 * `total` (avg), in percent. Buckets without a positive total are skipped.
 */
function peakShareOf(
  series: Series<HostAvg> | null,
  used: "mem_in_use_bytes" | "gpu_mem_used_bytes",
  total: "mem_total_bytes" | "gpu_mem_total_bytes",
): number | null {
  return peak(
    (series?.points ?? []).map((p) => {
      const u = p.max[used] ?? p.avg[used];
      const t = p.avg[total];
      return u != null && t ? (u / t) * 100 : null;
    }),
  );
}

function avgOf<T, K extends keyof T & string>(
  series: Series<T> | null,
  key: K,
): number | null {
  return mean((series?.points ?? []).map((p) => p.avg[key] as number | null));
}

/** Headline numbers for the selected range. */
export function summarize(h: LiveHistory): RangeSummary {
  const inf: Series<InferenceAvg> | null = h.inference;
  const host: Series<HostAvg> | null = h.host;
  return {
    avgDecodeTps: mean(h.throughput.map((p) => p.decodeTps)),
    peakDecodeTps: peak(h.throughput.map((p) => p.decodeTpsMax ?? p.decodeTps)),
    avgPrefillTps: mean(h.throughput.map((p) => p.prefillTps)),
    peakPrefillTps: peak(
      h.throughput.map((p) => p.prefillTpsMax ?? p.prefillTps),
    ),
    peakActiveRequests: peakOf(inf, "in_flight"),
    peakQueued: peakOf(inf, "queued"),
    peakLongestWaitS: peakOf(inf, "longest_wait_s"),
    avgKvPct: pct(avgOf(inf, "kv_usage_ratio")),
    peakKvPct: pct(peakOf(inf, "kv_usage_ratio")),
    avgCacheHitPct: pct(avgOf(inf, "cache_hit_ratio")),
    avgDraftPct: pct(avgOf(inf, "draft_accept_ratio")),
    peakCpuPct: peakOf(host, "cpu_busy_pct"),
    peakGpuPct: peakOf(host, "gpu_busy_pct"),
    peakGpuMemBytes: peakOf(host, "gpu_mem_used_bytes"),
    peakGpuMemPct: peakShareOf(
      host,
      "gpu_mem_used_bytes",
      "gpu_mem_total_bytes",
    ),
    peakRamBytes: peakOf(host, "mem_in_use_bytes"),
    peakRamPct: peakShareOf(host, "mem_in_use_bytes", "mem_total_bytes"),
    peakCpuTempC: peakOf(host, "cpu_temp_c"),
    peakGpuTempC: peakOf(host, "gpu_temp_c"),
    peakSsdTempC: peakOf(host, "ssd_temp_c"),
    peakApuW: peakOf(host, "gpu_power_w"),
    peakWallW: peakOf(host, "wall_power_w"),
  };
}
