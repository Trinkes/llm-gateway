// [fork] W32: evictions on the Live page and in the request drawer.
import type {
  InferenceAvg,
  InferenceSnapshot,
  LiveHistory,
} from "../../../dashboard/src/lib/api";
import {
  evictionCoverage,
  evictionPoints,
  evictionStats,
  evictionTotals,
  fmtGpuEvicted,
  fmtSeconds,
  secondsTick,
} from "../../../dashboard/src/lib/liveEvictions";
import { describe, expect, it } from "vitest";

function history(
  rows: [ts: number, gpu: number | null, cache: number | null][],
): LiveHistory {
  return {
    from: 1000,
    to: 1030,
    bucketS: 10,
    inference: {
      binding: "HALOGEN",
      points: rows.map(([ts, gpu_evicted_s, cache_evicted]) => ({
        ts,
        ok: 1,
        samples: null,
        avg: { gpu_evicted_s, cache_evicted } as InferenceAvg,
        max: {},
      })),
    },
    host: null,
    throughput: [],
    models: [],
  };
}

describe("evictionPoints", () => {
  it("keeps zeros and leaves missing samples as gaps", () => {
    expect(
      evictionPoints(
        history([
          [1000, 0, 2],
          [1020, 134.5, null],
        ]),
      ),
    ).toEqual([
      { t: 1_000_000, gpuEvictedS: 0, cacheEvicted: 2 },
      { t: 1_010_000, gpuEvictedS: null, cacheEvicted: null },
      { t: 1_020_000, gpuEvictedS: 134.5, cacheEvicted: null },
    ]);
  });

  it("reads rows from a Worker without the columns as missing", () => {
    const h = history([[1000, 1, 1]]);
    h.inference!.points[0].avg = {} as InferenceAvg;
    expect(evictionPoints(h)[0]).toEqual({
      t: 1_000_000,
      gpuEvictedS: null,
      cacheEvicted: null,
    });
  });
});

describe("evictionStats", () => {
  it("adds up the range and names the worst bucket", () => {
    const points = evictionPoints(
      history([
        [1000, 2, 1],
        [1010, 134, 5],
        [1020, 0, 0],
      ]),
    );
    expect(evictionStats(points, 10)).toMatchObject([
      {
        key: "gpuEvictedS",
        value: "2 min 16 s",
        hint: "worst 10 s bucket: 2 min 14 s",
      },
      { key: "cacheEvicted", value: "6", hint: "worst 10 s bucket: 5" },
    ]);
  });

  it("shows a dash, not zero, when nothing is stored", () => {
    for (const s of evictionStats(evictionPoints(history([])), 600)) {
      expect(s.value).toBe("—");
      expect(s.hint).toBeUndefined();
    }
  });
});

describe("evictionCoverage", () => {
  it("is the share of buckets with a stored amount", () => {
    const points = evictionPoints(history([[1010, 0, 0]]));
    expect(evictionCoverage(points)).toBeCloseTo(1 / 3);
    expect(evictionCoverage([])).toBe(0);
  });
});

describe("evictionTotals", () => {
  it("labels the server's running totals", () => {
    const inf = { gpuEvictedSecondsTotal: 4337.6, cacheEvictedTotal: 4318 };
    expect(evictionTotals(inf as InferenceSnapshot)).toBe(
      "Since restart: GPU queues evicted 1 h 12 min · 4,318 cache entries dropped",
    );
  });

  it("is empty without a source or counters", () => {
    expect(evictionTotals(null)).toBeNull();
    expect(evictionTotals({} as InferenceSnapshot)).toBeNull();
  });
});

describe("fmtSeconds", () => {
  it.each([
    [0, "0 s"],
    [0.018, "18 ms"],
    [4.567, "4.6 s"],
    [59.96, "1 min"],
    [134, "2 min 14 s"],
    [3599.7, "1 h"],
    [4337.6, "1 h 12 min"],
  ])("%d -> %s", (s, text) => expect(fmtSeconds(s)).toBe(text));
});

describe("secondsTick", () => {
  it.each([
    [0, "0 s"],
    [0.75, "0.8 s"],
    [140, "140 s"],
  ])("%d -> %s", (s, text) => expect(secondsTick(s)).toBe(text));
});

describe("fmtGpuEvicted", () => {
  it("never shows missing samples as zero", () => {
    expect(fmtGpuEvicted({ seconds: 0, complete: true })).toBe("0 s");
    expect(fmtGpuEvicted({ seconds: 37.3, complete: true })).toBe("37.3 s");
    expect(fmtGpuEvicted({ seconds: 37.3, complete: false })).toBe(
      "at least 37.3 s",
    );
    expect(fmtGpuEvicted({ seconds: 0, complete: false })).toBe("—");
    expect(fmtGpuEvicted(null)).toBe("—");
    expect(fmtGpuEvicted(undefined)).toBe("—");
  });
});
