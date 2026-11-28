// [fork] W32: GPU queue evictions and dropped prompt-cache entries over time
// (live window and stored ranges). One chart each: their units differ.
import type { LiveHistory } from "../lib/api";
import { bucketLabel } from "../lib/liveChart";
import {
  CACHE_EVICTED_LINE,
  GPU_EVICTED_LINE,
  evictionCoverage,
  evictionPoints,
  evictionStats,
  fmtEntries,
  fmtSeconds,
  secondsTick,
} from "../lib/liveEvictions";
import { LiveLineChart } from "./LiveLineChart";
import { LiveStatRow } from "./LiveStatRow";
import { Card, EmptyState } from "./ui";
import { useMemo } from "react";

const CHART_HEIGHT = 160;
/**
 * Below this share of buckets with samples, the card says totals are partial.
 * The newest ~2 min of the 10 min live window are normally not stored yet.
 */
const FULL_COVERAGE = 0.75;

export function LiveEvictionsCard({
  history,
  domain,
  note,
  totals,
}: {
  /** Null while loading or when the stored samples are unavailable. */
  history: LiveHistory | null;
  /** [from, to] in ms. */
  domain: [number, number];
  /** Where the samples come from, e.g. how late they are. */
  note?: string;
  /** The server's running totals. */
  totals?: string | null;
}) {
  const points = useMemo(
    () => (history ? evictionPoints(history) : []),
    [history],
  );
  // The live window moves on between reads: count only what the charts show.
  const shown = points.filter((p) => p.t >= domain[0] && p.t < domain[1]);
  const coverage = evictionCoverage(shown);
  const bucketS = history?.bucketS ?? 0;
  const subtitle = [
    history &&
      `Per ${bucketLabel(bucketS)}; a long GPU eviction can be counted late`,
    note,
    coverage > 0 &&
      coverage < FULL_COVERAGE &&
      `partial totals: samples for ${Math.max(1, Math.round(coverage * 100))}% of this range`,
    totals,
  ]
    .filter(Boolean)
    .join(" · ");
  const [gpu, cache] = evictionStats(shown, bucketS);

  return (
    <Card title="Evictions" subtitle={subtitle}>
      {coverage === 0 ? (
        <EmptyState title="No stored eviction samples in this range." />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="min-w-0">
            <LiveStatRow stats={[gpu]} />
            <LiveLineChart
              data={shown}
              domain={domain}
              lines={[GPU_EVICTED_LINE]}
              left={{ tick: secondsTick, value: fmtSeconds }}
              height={CHART_HEIGHT}
            />
          </div>
          <div className="min-w-0">
            <LiveStatRow stats={[cache]} />
            <LiveLineChart
              data={shown}
              domain={domain}
              lines={[CACHE_EVICTED_LINE]}
              left={{ allowDecimals: false, tick: fmtEntries }}
              height={CHART_HEIGHT}
            />
          </div>
        </div>
      )}
    </Card>
  );
}
