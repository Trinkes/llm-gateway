// [fork] W32: GPU queue evictions and dropped prompt-cache entries, from the
// stored samples only. Both are amounts per bucket: adding the Live page's 2 s
// polls to the 10 s rows could count an eviction twice.
import type { ChartLine } from "../components/LiveLineChart";
import type { GpuEvicted, InferenceSnapshot, LiveHistory } from "./api";
import { bucketLabel } from "./liveChart";
import type { LiveStat } from "./liveStats";
import { fillBuckets } from "./timeRange";

export interface EvictionPoint {
  t: number;
  /** GPU eviction seconds counted in the bucket; can exceed its length. */
  gpuEvictedS: number | null;
  /** Prompt-cache entries dropped in the bucket. */
  cacheEvicted: number | null;
}

export const GPU_EVICTED_LINE: ChartLine<EvictionPoint> = {
  key: "gpuEvictedS",
  name: "GPU queues evicted",
  color: "#6366f1",
};

export const CACHE_EVICTED_LINE: ChartLine<EvictionPoint> = {
  key: "cacheEvicted",
  name: "Cache entries dropped",
  color: "#0d9488",
};

const DASH = "—";

/** "18 ms", "4.6 s", "2 min 14 s", "1 h 12 min". */
export function fmtSeconds(seconds: number): string {
  if (seconds > 0 && seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  const tenths = Math.round(seconds * 10) / 10;
  if (tenths < 60) return `${tenths} s`;
  const whole = Math.round(seconds);
  const parts = (big: number, unit: string, small: number, sub: string) =>
    small === 0 ? `${big} ${unit}` : `${big} ${unit} ${small} ${sub}`;
  if (whole < 3600) {
    return parts(Math.floor(whole / 60), "min", whole % 60, "s");
  }
  const minutes = Math.round(whole / 60);
  return parts(Math.floor(minutes / 60), "h", minutes % 60, "min");
}

/** Axis label: plain seconds, short enough not to wrap. */
export function secondsTick(value: number): string {
  return value < 10
    ? `${Number(value.toFixed(1))} s`
    : `${Math.round(value)} s`;
}

export function fmtEntries(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** One point per bucket of the range; a bucket without an amount is a gap. */
export function evictionPoints(h: LiveHistory): EvictionPoint[] {
  // ?? null: an older Worker's rows do not have these columns.
  const stored = (h.inference?.points ?? []).map((p) => ({
    t: p.ts,
    gpuEvictedS: p.avg.gpu_evicted_s ?? null,
    cacheEvicted: p.avg.cache_evicted ?? null,
  }));
  return fillBuckets(stored, h.from, h.to, h.bucketS, (t) => ({
    t,
    gpuEvictedS: null,
    cacheEvicted: null,
  })).map((p) => ({ ...p, t: p.t * 1000 }));
}

/** Share (0-1) of the buckets with at least one stored amount. */
export function evictionCoverage(points: EvictionPoint[]): number {
  if (points.length === 0) return 0;
  const known = points.filter(
    (p) => p.gpuEvictedS !== null || p.cacheEvicted !== null,
  );
  return known.length / points.length;
}

/** Total and worst bucket of each amount; a dash when nothing is stored. */
export function evictionStats(
  points: EvictionPoint[],
  bucketS: number,
): LiveStat[] {
  const stat = (
    line: ChartLine<EvictionPoint>,
    format: (value: number) => string,
  ): LiveStat => {
    const values = points.map((p) => p[line.key]).filter((v) => v !== null);
    const base = { key: line.key, label: line.name, color: line.color };
    if (values.length === 0) return { ...base, value: DASH };
    const worst = values.reduce((a, b) => Math.max(a, b), 0);
    return {
      ...base,
      value: format(values.reduce((a, b) => a + b, 0)),
      hint: `worst ${bucketLabel(bucketS)} bucket: ${format(worst)}`,
    };
  };
  return [
    stat(GPU_EVICTED_LINE, fmtSeconds),
    stat(CACHE_EVICTED_LINE, fmtEntries),
  ];
}

/** The server's running totals; null without a source or its counters. */
export function evictionTotals(inf: InferenceSnapshot | null): string | null {
  const parts: string[] = [];
  if (inf?.gpuEvictedSecondsTotal != null) {
    parts.push(`GPU queues evicted ${fmtSeconds(inf.gpuEvictedSecondsTotal)}`);
  }
  if (inf?.cacheEvictedTotal != null) {
    parts.push(`${fmtEntries(inf.cacheEvictedTotal)} cache entries dropped`);
  }
  return parts.length === 0 ? null : `Since restart: ${parts.join(" · ")}`;
}

/** A request's GPU evictions. Missing samples never read as "0 s". */
export function fmtGpuEvicted(evicted: GpuEvicted | null | undefined): string {
  if (!evicted) return DASH;
  if (evicted.complete) return fmtSeconds(evicted.seconds);
  return evicted.seconds > 0 ? `at least ${fmtSeconds(evicted.seconds)}` : DASH;
}
