// [fork] W11: live view of the self-hosted box (throughput, queue, KV,
// cache, CPU/RAM/GPU, temperatures, power). Live mode polls GET /api/live and
// keeps ~10 min of points in the browser, filled with the stored 10 s samples
// of that window wherever it did not poll (before load, hidden tab); past ranges
// read the stored history (GET /api/live/history) through LiveHistoryView.
import { LiveBackendsCard } from "../components/LiveBackendsCard";
import { LiveGauge } from "../components/LiveGauge";
import { LiveHistoryView } from "../components/LiveHistoryView";
import { LiveInFlightCard } from "../components/LiveInFlightCard";
import { LiveModelsCard } from "../components/LiveModelsCard";
import { LiveTempChart } from "../components/LiveTempChart";
import {
  DECODE_COLOR,
  LiveThroughputChart,
  PREFILL_COLOR,
} from "../components/LiveThroughputChart";
import { LiveTrendCards } from "../components/LiveTrendCards";
import { RamBreakdownBar } from "../components/RamBreakdownBar";
import { ThroughputStat } from "../components/ThroughputStat";
import { TimeRangeControl } from "../components/TimeRangeControl";
import { Badge, Card, EmptyState, Spinner, StatCard } from "../components/ui";
import { apiGet, liveHistory, type LiveSnapshot } from "../lib/api";
import {
  fmtCount,
  fmtDateTime,
  fmtMs,
  fmtTokens,
  fmtTps,
  pct,
  rowDecodeTps,
} from "../lib/format";
import {
  fmtC,
  fmtW,
  fmtGb,
  liveWindow,
  seededLivePoints,
  throughputEmptyTitle,
  throughputPoints,
  throughputStats,
} from "../lib/liveChart";
import { LIVE_RANGES, historyPoints } from "../lib/liveHistory";
import { busyBands } from "../lib/liveInFlight";
import {
  LIVE_POLL_MS,
  LIVE_SEED_REFRESH_MS,
  advanceLive,
  percentOf,
  ratio,
  type LiveSeriesState,
} from "../lib/liveSeries";
import { ramBreakdown } from "../lib/ramBreakdown";
import { formatUsage } from "../lib/requestKinds";
import type { RangePreset } from "../lib/timeRange";
import { useLiveRange } from "../lib/useLiveRange";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

const UNAVAILABLE = "Unavailable";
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
  const cacheRate = inf
    ? ratio(
        inf.cacheHitsTotal,
        inf.cacheHitsTotal !== null && inf.cacheMissesTotal !== null
          ? inf.cacheHitsTotal + inf.cacheMissesTotal
          : null,
      )
    : null;
  const draftRate = inf
    ? ratio(inf.draftAcceptedTotal, inf.draftTokensTotal)
    : null;
  const last = snapshot.lastRequest;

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
        <div className="flex items-center gap-2">
          {inf?.version && <Badge tone="gray">v{inf.version}</Badge>}
          <Badge tone={live.isError ? "red" : "green"}>
            {live.isError
              ? "Connection lost"
              : `Updated ${fmtClock(snapshot.at)}`}
          </Badge>
          {control}
        </div>
      </div>

      {/* [fork] W24: what is running and queued, and each backend's state. */}
      <LiveInFlightCard entries={snapshot.inFlight} />
      <LiveBackendsCard backends={snapshot.backends} />

      <LiveModelsCard models={snapshot.models} domain={domain} bucketS={10} />

      <Card
        title="Aggregate throughput"
        subtitle={
          throughputEmpty === null
            ? "From finished requests · 10 s buckets · current = last 1 min avg"
            : undefined
        }
        actions={
          throughputEmpty === null ? (
            <div className="flex gap-6">
              <ThroughputStat
                label="Decode"
                color={DECODE_COLOR}
                value={tps.decodeNow}
                peak={tps.decodePeak}
              />
              <ThroughputStat
                label="Prefill"
                color={PREFILL_COLOR}
                value={tps.prefillNow}
                peak={tps.prefillPeak}
              />
            </div>
          ) : undefined
        }
      >
        {throughputEmpty === null ? (
          <LiveThroughputChart
            data={throughputPoints(snapshot.throughput)}
            domain={domain}
            bands={busyBands(
              snapshot.models,
              snapshot.inFlight,
              10,
              snapshot.at,
            )}
          />
        ) : (
          <EmptyState title={throughputEmpty} />
        )}
      </Card>

      {/* [fork] W22: these read one inference server's own counters, not the box. */}
      {inf && (
        <p className="-mb-3 text-xs text-gray-500">
          From {inf.binding} counters
        </p>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Active requests"
          value={
            inf ? `${inf.inFlight ?? "—"} / ${inf.slots ?? "—"}` : UNAVAILABLE
          }
          hint={
            inf
              ? `${inf.queued ?? "—"} queued · longest wait ${fmtMs(inf.longestWaitS === null ? null : inf.longestWaitS * 1000)}`
              : undefined
          }
          tone={inf?.queued ? "red" : "default"}
        />
        <StatCard
          label="KV pool"
          value={
            inf?.kvUsageRatio != null ? pct(inf.kvUsageRatio) : UNAVAILABLE
          }
          hint={
            inf
              ? `${fmtTokens(inf.kvReservedTokens)} reserved of ${fmtTokens(inf.kvPoolPositions)}`
              : undefined
          }
        />
        <StatCard
          label="Prompt cache hits"
          value={cacheRate !== null ? pct(cacheRate) : UNAVAILABLE}
          hint={
            inf
              ? `${fmtTokens(inf.cacheTokensSavedTotal)} tokens saved`
              : undefined
          }
          tone={cacheRate !== null && cacheRate >= 0.8 ? "green" : "default"}
        />
        <StatCard
          label="Draft acceptance"
          value={draftRate !== null ? pct(draftRate) : UNAVAILABLE}
          hint={
            inf ? `${fmtCount(inf.draftTokensTotal)} drafted tokens` : undefined
          }
        />
      </div>

      <LiveTrendCards data={livePoints} domain={domain} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="System vitals" subtitle={host ? undefined : UNAVAILABLE}>
          {host ? (
            <div className="space-y-5 p-5">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <LiveGauge label="CPU" percent={now?.cpuPercent ?? null} />
                <LiveGauge
                  label="RAM"
                  percent={ram?.inUsePercent ?? null}
                  hint={`${fmtGb(ram?.inUseBytes ?? null)} of ${fmtGb(host.memTotalBytes)}`}
                />
                <LiveGauge label="GPU" percent={host.gpuBusyPercent} />
                <LiveGauge
                  label="GPU memory"
                  percent={percentOf(
                    host.gpuMemUsedBytes,
                    host.gpuMemTotalBytes,
                  )}
                  hint={`${fmtGb(host.gpuMemUsedBytes)} · part of RAM`}
                />
              </div>
              {ram && <RamBreakdownBar ram={ram} />}
            </div>
          ) : (
            <EmptyState title="Host metrics unavailable" />
          )}
        </Card>

        <Card
          title="Temperatures and power"
          subtitle={
            host
              ? `CPU ${fmtC(host.cpuTempC)} · GPU ${fmtC(host.gpuTempC)} · SSD ${fmtC(host.ssdTempC)} · APU ${fmtW(host.gpuPowerW)} · Wall ${fmtW(host.wallPowerW)}`
              : UNAVAILABLE
          }
        >
          {host ? (
            <LiveTempChart data={livePoints} domain={domain} />
          ) : (
            <EmptyState title="Host metrics unavailable" />
          )}
        </Card>
      </div>

      {/* [fork] W17: last request shown by its kind unit */}
      <Card
        title="Last request"
        subtitle={
          last
            ? `${last.kind_label} · ${last.model} · ${fmtDateTime(last.timestamp).full}`
            : undefined
        }
      >
        {last ? (
          last.kind_unit === "tokens" ? (
            <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
              <StatCard
                label="Decode"
                value={fmtTps(rowDecodeTps(last.tokens_output, last.decode_ms))}
              />
              <StatCard label="TTFT" value={fmtMs(last.ttft_ms)} />
              <StatCard
                label="Prompt tokens"
                value={fmtTokens(last.tokens_input)}
              />
              <StatCard
                label="Completion tokens"
                value={fmtTokens(last.tokens_output)}
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-4">
              <StatCard label="Kind" value={last.kind_label} />
              <StatCard label="Duration" value={fmtMs(last.latency_ms)} />
              {last.kind_unit === "images" && (
                <StatCard
                  label="Images"
                  value={formatUsage("images", { units: last.units })}
                />
              )}
            </div>
          )
        ) : (
          <EmptyState title="No requests yet" />
        )}
      </Card>
    </div>
  );
}
