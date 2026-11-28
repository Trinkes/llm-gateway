// [fork] W12: the Live page for a past range: stored box history (10 s rows,
// or 10-min rows beyond 2 h) instead of the 2 s poll.
import type { LiveHistory } from "../lib/api";
import { hasStoredSamples, historySubtitle } from "../lib/liveChart";
import { summarize, type HistoryPoint } from "../lib/liveHistory";
import { busyBands } from "../lib/liveInFlight";
import { rangeBoxStats } from "../lib/liveStats";
import { throughputLiveStats } from "../lib/throughputStats";
import { LiveBackendsCard } from "./LiveBackendsCard";
import { LiveBusyCard } from "./LiveBusyCard";
import { LiveEvictionsCard } from "./LiveEvictionsCard";
import { LiveThroughputCard } from "./LiveThroughputCard";
import { LiveTrendCards } from "./LiveTrendCards";
import { EmptyState, Spinner } from "./ui";
import type { ReactNode } from "react";

const NO_SAMPLES = "No stored samples in this range.";

export function LiveHistoryView({
  control,
  loading,
  error,
  history,
  data,
  domain,
}: {
  control: ReactNode;
  loading: boolean;
  error: unknown;
  history: LiveHistory | null;
  data: HistoryPoint[];
  /** [from, to] in ms. */
  domain: [number, number];
}) {
  const header = (subtitle: ReactNode) => (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Live</h1>
        <p className="text-sm text-gray-500">{subtitle}</p>
      </div>
      {control}
    </div>
  );

  if (loading) {
    return (
      <div className="space-y-6">
        {header("Loading stored samples…")}
        <Spinner />
      </div>
    );
  }
  if (!history) {
    return (
      <div className="space-y-6">
        {header("Stored samples")}
        <EmptyState
          title="History unavailable"
          description={error instanceof Error ? error.message : undefined}
        />
      </div>
    );
  }

  const sum = summarize(history);
  const empty = hasStoredSamples(history) ? undefined : (
    <EmptyState title={NO_SAMPLES} />
  );
  return (
    <div className="space-y-6">
      {header(historySubtitle(history.bucketS))}

      <LiveBackendsCard models={history.models} bucketS={history.bucketS} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <LiveBusyCard models={history.models} domain={domain} />
        <LiveThroughputCard
          subtitle="All backends · from finished requests"
          stats={throughputLiveStats(
            { value: sum.avgDecodeTps, peak: sum.peakDecodeTps },
            { value: sum.avgPrefillTps, peak: sum.peakPrefillTps },
            "avg",
          )}
          data={data}
          domain={domain}
          bands={busyBands(history.models, [], history.bucketS, domain[1])}
          empty={empty}
        />
      </div>

      <LiveEvictionsCard history={history} domain={domain} />

      <LiveTrendCards
        data={data}
        domain={domain}
        stats={rangeBoxStats(sum)}
        server={history.inference?.binding ?? null}
        empty={empty}
      />
    </div>
  );
}
