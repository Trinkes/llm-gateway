// [fork] W26: the values in the Live chart cards, live and for a stored range.
import type {
  HostSnapshot,
  InferenceSnapshot,
} from "../../../dashboard/src/lib/api";
import {
  summarize,
  type RangeSummary,
} from "../../../dashboard/src/lib/liveHistory";
import type { LivePoint } from "../../../dashboard/src/lib/liveSeries";
import {
  liveBoxStats,
  rangeBoxStats,
  sinceRestart,
  type LiveStat,
} from "../../../dashboard/src/lib/liveStats";
import { throughputLiveStats } from "../../../dashboard/src/lib/throughputStats";
import { describe, expect, it } from "vitest";

const GB = 1024 ** 3;

const INFERENCE: InferenceSnapshot = {
  binding: "HALOGEN",
  sampledAt: 0,
  version: null,
  slots: 3,
  inFlight: 1,
  queued: 0,
  longestWaitS: 0,
  kvUsageRatio: 0.88,
  kvPoolPositions: 524288,
  kvReservedTokens: 0,
  predictedTokensTotal: null,
  promptTokensTotal: null,
  cacheHitsTotal: 1730,
  cacheMissesTotal: 371,
  cacheTokensSavedTotal: 77_600_000,
  draftTokensTotal: 985_200,
  draftAcceptedTotal: 778_000,
  gpuEvictedSecondsTotal: 4337.6,
  cacheEvictedTotal: 4318,
};

const HOST: HostSnapshot = {
  binding: "BOX",
  sampledAt: 0,
  cpuIdleSecondsTotal: null,
  cpuSecondsTotal: null,
  memTotalBytes: 100 * GB,
  memAvailableBytes: 50 * GB,
  memMappedBytes: 45 * GB,
  gpuBusyPercent: 85,
  gpuMemUsedBytes: 34 * GB,
  gpuMemTotalBytes: 100 * GB,
  cpuTempC: 46,
  gpuTempC: 45,
  ssdTempC: 38,
  gpuPowerW: 79,
  wallPowerW: 19,
  wallAgeS: 8.4,
};

function point(over: Partial<LivePoint> = {}): LivePoint {
  return {
    t: 0,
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
    ...over,
  };
}

function stat(stats: LiveStat[], key: string): LiveStat {
  const found = stats.find((s) => s.key === key);
  if (!found) throw new Error(`no stat ${key}`);
  return found;
}

describe("liveBoxStats", () => {
  it("averages the charted cache and draft points, not the running totals", () => {
    const { inference } = liveBoxStats(INFERENCE, HOST, null, [
      point({ cacheHitPct: 100, draftPct: 70 }),
      point(),
      point({ cacheHitPct: 90, draftPct: 80 }),
    ]);
    expect(stat(inference, "cacheHitPct").value).toBe("95%");
    expect(stat(inference, "draftPct").value).toBe("75%");
  });

  it("shows no cache value when the window had no lookups", () => {
    const { inference } = liveBoxStats(INFERENCE, HOST, null, [point()]);
    expect(stat(inference, "cacheHitPct").value).toBe("—");
  });

  it("keeps held KV apart from what requests reserved", () => {
    const kv = stat(liveBoxStats(INFERENCE, HOST, null, []).inference, "kvPct");
    expect(kv.value).toBe("88%");
    expect(kv.hint).toBe("reserved by requests: 0 of 524.3K");
  });

  it("flags a queue only while requests wait", () => {
    const queued = (n: number) =>
      stat(
        liveBoxStats({ ...INFERENCE, queued: n }, HOST, null, []).requests,
        "queued",
      );
    expect(queued(0).alert).toBe(false);
    expect(queued(2)).toMatchObject({ value: "2", alert: true });
  });

  it("shows slots, system use and the wall reading's age", () => {
    const s = liveBoxStats(INFERENCE, HOST, point({ cpuPercent: 3 }), []);
    expect(stat(s.requests, "activeRequests").value).toBe("1 / 3");
    expect(stat(s.usage, "cpuPercent").value).toBe("3%");
    expect(stat(s.usage, "ramPct").value).toBe("95%");
    expect(stat(s.usage, "gpuMemPct")).toMatchObject({
      value: "34%",
      hint: "34.0 GB · part of RAM",
    });
    expect(stat(s.temps, "wallPowerW")).toMatchObject({
      value: "19 W",
      hint: "read 8 s ago",
    });
  });

  it("shows dashes when both sources are down", () => {
    const s = liveBoxStats(null, null, point({ cpuPercent: 3 }), []);
    const all = [...s.requests, ...s.inference, ...s.usage, ...s.temps];
    expect(new Set(all.map((x) => x.value))).toEqual(new Set(["—"]));
    expect(all.some((x) => x.hint?.includes("read"))).toBe(false);
  });
});

describe("sinceRestart", () => {
  it("labels the running totals, and is empty without a source", () => {
    expect(sinceRestart(INFERENCE)).toBe(
      "Since restart: 77.6M cached tokens saved · 985.2K tokens drafted",
    );
    expect(sinceRestart(null)).toBeNull();
  });
});

describe("rangeBoxStats", () => {
  const EMPTY: RangeSummary = summarize({
    from: 0,
    to: 10,
    bucketS: 10,
    inference: null,
    host: null,
    throughput: [],
    models: [],
  });

  it("keeps the range's averages and peaks, and says which is which", () => {
    const s = rangeBoxStats({
      ...EMPTY,
      peakActiveRequests: 3,
      peakQueued: 2,
      peakLongestWaitS: 45,
      avgKvPct: 60,
      peakKvPct: 90,
      avgCacheHitPct: 70,
      peakRamPct: 95,
      peakRamBytes: 118 * GB,
      peakWallW: 195,
    });
    expect(stat(s.requests, "activeRequests")).toMatchObject({
      value: "3",
      hint: "peak",
    });
    expect(stat(s.requests, "queued").alert).toBe(true);
    expect(stat(s.requests, "longestWaitS").value).toBe("45.00s");
    expect(stat(s.inference, "kvPct")).toMatchObject({
      value: "60%",
      hint: "avg · peak 90%",
    });
    expect(stat(s.inference, "cacheHitPct").hint).toBe("avg");
    expect(stat(s.usage, "ramPct")).toMatchObject({
      value: "95%",
      hint: "peak · 118.0 GB",
    });
    expect(stat(s.temps, "wallPowerW")).toMatchObject({
      value: "195 W",
      hint: "peak",
    });
  });

  it("shows dashes for a range without samples", () => {
    const s = rangeBoxStats(EMPTY);
    const all = [...s.requests, ...s.inference, ...s.usage, ...s.temps];
    expect(new Set(all.map((x) => x.value))).toEqual(new Set(["—"]));
  });
});

describe("throughputLiveStats", () => {
  it("keeps decode and prefill apart and says what each value covers", () => {
    const stats = throughputLiveStats(
      { value: 21, peak: 78 },
      { value: null, peak: 646.3 },
      "1 min avg",
    );
    expect(stat(stats, "decodeTps")).toMatchObject({
      value: "21.0 tok/s",
      hint: "1 min avg · peak 78.0 tok/s",
    });
    expect(stat(stats, "prefillTps")).toMatchObject({
      value: "—",
      hint: "1 min avg · peak 646.3 tok/s",
    });
  });
});
