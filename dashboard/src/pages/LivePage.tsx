// [fork] W11: live view of the self-hosted box (throughput, queue, KV,
// cache, CPU/RAM/GPU, temperatures, power). Live mode polls GET /api/live and
// keeps ~10 min of points in the browser, filled with the stored 10 s samples
// of that window wherever it did not poll (before load, hidden tab); past ranges
// read the stored history (GET /api/live/history) through LiveHistoryView.
import { LiveBackendsCard } from "../components/LiveBackendsCard";
import { LiveBusyCard } from "../components/LiveBusyCard";
import { LiveEvictionsCard } from "../components/LiveEvictionsCard";
import { LiveHistoryView } from "../components/LiveHistoryView";
import { LiveInFlightCard } from "../components/LiveInFlightCard";
import { LiveLastRequest } from "../components/LiveLastRequest";
import { LiveThroughputCard } from "../components/LiveThroughputCard";
import { LiveTrendCards } from "../components/LiveTrendCards";
import { RamBreakdownBar } from "../components/RamBreakdownBar";
import { TimeRangeControl } from "../components/TimeRangeControl";
import { Badge, EmptyState, Spinner } from "../components/ui";
import { apiGet, liveHistory, type LiveSnapshot } from "../lib/api";
import {
  liveWindow,
  seededLivePoints,
  throughputEmptyTitle,
  throughputPoints,
  throughputStats,
} from "../lib/liveChart";
import { evictionTotals } from "../lib/liveEvictions";
import { LIVE_RANGES, historyPoints } from "../lib/liveHistory";
import { busyBands } from "../lib/liveInFlight";
import {
  LIVE_POLL_MS,
  LIVE_SEED_REFRESH_MS,
  advanceLive,
  type LiveSeriesState,
} from "../lib/liveSeries";
import { liveBoxStats, sinceRestart } from "../lib/liveStats";
import { ramBreakdown } from "../lib/ramBreakdown";
import { throughputLiveStats } from "../lib/throughputStats";
import type { RangePreset } from "../lib/timeRange";
import { useLiveRange } from "../lib/useLiveRange";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

/** Width of one live busy / throughput bucket, seconds. */
const BUCKET_S = 10;
const PRESETS = LIVE_RANGES.filter((r): r is RangePreset => r !== "live");
const LIVE_OPTION = { value: "live", label: "Live" };

function fmtClock(t: number): string {
  return new Date(t).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function LivePage() {
  const time = useLiveRange();
  const [series, setSeries] = useState<LiveSeriesState>({
    prev: null,
    points: [],
  });

  const live = useQuery({
    queryKey: ["live"],
    queryFn: () => apiGet<{ snapshot: LiveSnapshot }>("/api/live"),
    enabled: time.isLive,
    refetchInterval: LIVE_POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
  const snapshot = live.data?.snapshot ?? null;

  const stored = useQuery({
    queryKey: ["live-history", time.start, time.end, time.refreshes],
    queryFn: () => liveHistory(time.start, time.end),
    enabled: !time.isLive,
    staleTime: Infinity,
  });
  const history = stored.data ?? null;

  // Stored samples of the live window: the charts start full and stretches
  // without polls (hidden tab, failed requests) fill in. Reread every minute
  // and when the tab is shown again (the sampler writes ~1 min behind). Not
  // cached: a later visit needs the samples of its own window.
  const seed = useQuery({
    queryKey: ["live-seed"],
    queryFn: () => {
      const [from, to] = liveWindow(Date.now());
      return liveHistory(Math.floor(from / 1000), Math.ceil(to / 1000));
    },
    enabled: time.isLive,
    refetchInterval: LIVE_SEED_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: LIVE_SEED_REFRESH_MS / 2,
    gcTime: 0,
    retry: false,
  });
  const seedPoints = useMemo(
    () => (seed.data ? historyPoints(seed.data) : []),
    [seed.data],
  );

  useEffect(() => {
    if (snapshot) setSeries((current) => advanceLive(current, snapshot));
  }, [snapshot]);

  const windowStart = snapshot ? liveWindow(snapshot.at)[0] : 0;
  const livePoints = useMemo(
    () => seededLivePoints(seedPoints, series.points, windowStart),
    [seedPoints, series.points, windowStart],
  );
  const historyData = useMemo(
    () => (history ? historyPoints(history) : []),
    [history],
  );

  const control = (
    <TimeRangeControl
      time={{
        range: time.range,
        setRange: time.setRange,
        refresh: time.isLive ? () => void live.refetch() : time.refresh,
      }}
      allowed={PRESETS}
      leading={LIVE_OPTION}
      refreshing={time.isLive ? live.isFetching : stored.isFetching}
    />
  );

  if (!time.isLive) {
    return (
      <LiveHistoryView
        control={control}
        loading={stored.isLoading}
        error={stored.error}
        history={history}
        data={historyData}
        domain={[time.start * 1000, time.end * 1000]}
      />
    );
  }

  if (live.isLoading) return <Spinner />;
  if (!snapshot) {
    return (
      <div className="space-y-6">
        <div className="flex justify-end">{control}</div>
        <EmptyState
          title="Live data unavailable"
          description={
            live.error instanceof Error ? live.error.message : undefined
          }
        />
      </div>
    );
  }

  const inf = snapshot.inference;
  const host = snapshot.host;
  const now = series.points.length
    ? series.points[series.points.length - 1]
    : null;
  const domain = liveWindow(snapshot.at);
  const tps = throughputStats(snapshot.throughput);
  const throughputEmpty = throughputEmptyTitle(snapshot.throughput);
  const ram = host ? ramBreakdown(host) : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Live</h1>
          <p className="text-sm text-gray-500">
            Throughput, capacity and hardware of the self-hosted server, every{" "}
            {LIVE_POLL_MS / 1000} s. This view keeps the last ~10 min; pick a
            range for stored history.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {inf?.version && <Badge tone="gray">v{inf.version}</Badge>}
          <Badge tone={live.isError ? "red" : "green"}>
            {live.isError
              ? "Connection lost"
              : `Updated ${fmtClock(snapshot.at)}`}
          </Badge>
          {control}
        </div>
      </div>

      {/* [fork] W26: each value is shown once. Current state first, then the
          request log's charts, then the inference server's and the box's. */}
      <LiveBackendsCard
        backends={snapshot.backends}
        models={snapshot.models}
        bucketS={BUCKET_S}
      />
      <LiveInFlightCard entries={snapshot.inFlight} queues={snapshot.queues} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <LiveBusyCard models={snapshot.models} domain={domain} />
        <LiveThroughputCard
          subtitle="All backends · from finished requests · 10 s buckets"
          stats={throughputLiveStats(
            { value: tps.decodeNow, peak: tps.decodePeak },
            { value: tps.prefillNow, peak: tps.prefillPeak },
            "1 min avg",
          )}
          data={throughputPoints(snapshot.throughput)}
          domain={domain}
          bands={busyBands(
            snapshot.models,
            snapshot.inFlight,
            BUCKET_S,
            snapshot.at,
          )}
          empty={
            throughputEmpty === null ? undefined : (
              <EmptyState title={throughputEmpty} />
            )
          }
        />
      </div>

      <LiveEvictionsCard
        history={seed.data ?? null}
        domain={domain}
        note="stored samples, up to ~2 min behind"
        totals={evictionTotals(inf)}
      />

      <LiveTrendCards
        data={livePoints}
        domain={domain}
        stats={liveBoxStats(inf, host, now, livePoints)}
        server={inf?.binding ?? null}
        serverNote={inf ? undefined : "Server metrics unavailable"}
        totals={sinceRestart(inf)}
        hostNote={host ? undefined : "Host metrics unavailable"}
        usageFooter={ram && <RamBreakdownBar ram={ram} />}
      />

      {snapshot.lastRequest && (
        <LiveLastRequest request={snapshot.lastRequest} />
      )}
    </div>
  );
}
