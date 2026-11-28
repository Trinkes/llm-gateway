// [fork] W26: the values shown above each Live chart, one per chart line, so
// a number and its line share a name and colour and appear once on the page.
import type { ChartLine } from "../components/LiveLineChart";
import type { HostSnapshot, InferenceSnapshot } from "./api";
import { fmtCount, fmtMs, fmtTokens, pct } from "./format";
import { INFERENCE_LINES, REQUEST_LINES, USAGE_LINES } from "./liveBoxLines";
import { fmtC, fmtGb, fmtW } from "./liveChart";
import type { RangeSummary } from "./liveHistory";
import { percentOf, type LivePoint } from "./liveSeries";
import { TEMP_LINES } from "./liveTempLines";
import { ramBreakdown } from "./ramBreakdown";

export interface LiveStat {
  /** The chart line's data key. */
  key: string;
  label: string;
  /** Same colour as the chart line. */
  color: string;
  value: string;
  hint?: string;
  /** Draws attention to the value (requests are waiting). */
  alert?: boolean;
}

export interface BoxStats {
  requests: LiveStat[];
  inference: LiveStat[];
  usage: LiveStat[];
  temps: LiveStat[];
}

type StatValue = Pick<LiveStat, "value" | "hint" | "alert">;

const DASH = "—";

function percent(value: number | null): string {
  return value === null ? DASH : pct(value / 100);
}

function count(value: number | null): string {
  return value === null ? DASH : String(Math.round(value));
}

function seconds(value: number | null): string {
  return fmtMs(value === null ? null : value * 1000);
}

/** One stat per chart line, in the lines' order. */
function lineStats(
  lines: ChartLine<LivePoint>[],
  values: Partial<Record<keyof LivePoint, StatValue>>,
): LiveStat[] {
  return lines.map(({ key, name, color }) => ({
    key,
    label: name,
    color,
    ...(values[key] ?? { value: DASH }),
  }));
}

/** Mean of the points that have a value: intervals without lookups are skipped. */
function averageOf(
  points: LivePoint[],
  key: "cacheHitPct" | "draftPct",
): number | null {
  const values = points.map((p) => p[key]).filter((v) => v !== null);
  return values.length === 0
    ? null
    : values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Current values. Cache hits and draft acceptance average the points the chart
 * draws: the server's own counters run since it started, so their ratio can
 * be far from what the chart shows.
 */
export function liveBoxStats(
  inf: InferenceSnapshot | null,
  host: HostSnapshot | null,
  now: LivePoint | null,
  points: LivePoint[],
): BoxStats {
  const ram = host ? ramBreakdown(host) : null;
  const average = (key: "cacheHitPct" | "draftPct"): StatValue => ({
    value: percent(inf ? averageOf(points, key) : null),
    hint: "10 min avg",
  });
  return {
    requests: lineStats(REQUEST_LINES, {
      activeRequests: {
        value: inf ? `${count(inf.inFlight)} / ${count(inf.slots)}` : DASH,
        hint: "slots in use",
      },
      queued: {
        value: count(inf?.queued ?? null),
        alert: (inf?.queued ?? 0) > 0,
      },
      longestWaitS: { value: seconds(inf?.longestWaitS ?? null) },
    }),
    inference: lineStats(INFERENCE_LINES, {
      kvPct: {
        value: percent(percentOf(inf?.kvUsageRatio, 1)),
        hint: inf
          ? `reserved by requests: ${fmtTokens(inf.kvReservedTokens)} of ${fmtTokens(inf.kvPoolPositions)}`
          : undefined,
      },
      cacheHitPct: average("cacheHitPct"),
      draftPct: average("draftPct"),
    }),
    usage: lineStats(USAGE_LINES, {
      cpuPercent: { value: percent(host ? (now?.cpuPercent ?? null) : null) },
      ramPct: { value: percent(ram?.inUsePercent ?? null) },
      gpuBusyPercent: { value: percent(host?.gpuBusyPercent ?? null) },
      gpuMemPct: {
        value: percent(
          percentOf(host?.gpuMemUsedBytes, host?.gpuMemTotalBytes),
        ),
        hint: host ? `${fmtGb(host.gpuMemUsedBytes)} · part of RAM` : undefined,
      },
    }),
    temps: lineStats(TEMP_LINES, {
      cpuTempC: { value: fmtC(host?.cpuTempC ?? null) },
      gpuTempC: { value: fmtC(host?.gpuTempC ?? null) },
      ssdTempC: { value: fmtC(host?.ssdTempC ?? null) },
      gpuPowerW: { value: fmtW(host?.gpuPowerW ?? null) },
      wallPowerW: {
        value: fmtW(host?.wallPowerW ?? null),
        // == null: an older Worker's snapshot has no age.
        hint:
          host?.wallAgeS == null
            ? undefined
            : `read ${Math.round(host.wallAgeS)} s ago`,
      },
    }),
  };
}

/** The server's running totals, labelled as such; null without a source. */
export function sinceRestart(inf: InferenceSnapshot | null): string | null {
  return inf
    ? `Since restart: ${fmtTokens(inf.cacheTokensSavedTotal)} cached tokens saved · ${fmtCount(inf.draftTokensTotal)} tokens drafted`
    : null;
}

/** A stored range's averages and peaks; each hint says which one it is. */
export function rangeBoxStats(sum: RangeSummary): BoxStats {
  const peak = (value: string): StatValue => ({ value, hint: "peak" });
  const peakGb = (share: number | null, bytes: number | null): StatValue => ({
    value: percent(share),
    hint: `peak · ${fmtGb(bytes)}`,
  });
  return {
    requests: lineStats(REQUEST_LINES, {
      activeRequests: peak(count(sum.peakActiveRequests)),
      queued: {
        ...peak(count(sum.peakQueued)),
        alert: (sum.peakQueued ?? 0) > 0,
      },
      longestWaitS: peak(seconds(sum.peakLongestWaitS)),
    }),
    inference: lineStats(INFERENCE_LINES, {
      kvPct: {
        value: percent(sum.avgKvPct),
        hint: `avg · peak ${percent(sum.peakKvPct)}`,
      },
      cacheHitPct: { value: percent(sum.avgCacheHitPct), hint: "avg" },
      draftPct: { value: percent(sum.avgDraftPct), hint: "avg" },
    }),
    usage: lineStats(USAGE_LINES, {
      cpuPercent: peak(percent(sum.peakCpuPct)),
      ramPct: peakGb(sum.peakRamPct, sum.peakRamBytes),
      gpuBusyPercent: peak(percent(sum.peakGpuPct)),
      gpuMemPct: peakGb(sum.peakGpuMemPct, sum.peakGpuMemBytes),
    }),
    temps: lineStats(TEMP_LINES, {
      cpuTempC: peak(fmtC(sum.peakCpuTempC)),
      gpuTempC: peak(fmtC(sum.peakGpuTempC)),
      ssdTempC: peak(fmtC(sum.peakSsdTempC)),
      gpuPowerW: peak(fmtW(sum.peakApuW)),
      wallPowerW: peak(fmtW(sum.peakWallW)),
    }),
  };
}
