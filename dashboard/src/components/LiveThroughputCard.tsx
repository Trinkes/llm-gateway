// [fork] W26: the Live page's throughput card (live and stored ranges).
import type { ThroughputChartPoint } from "../lib/liveChart";
import type { BusyBand } from "../lib/liveInFlight";
import type { LiveStat } from "../lib/liveStats";
import { LiveStatRow } from "./LiveStatRow";
import { LiveThroughputChart } from "./LiveThroughputChart";
import { Card } from "./ui";
import type { ReactNode } from "react";

export function LiveThroughputCard({
  subtitle,
  stats,
  data,
  domain,
  bands,
  empty,
}: {
  subtitle: string;
  stats: LiveStat[];
  data: ThroughputChartPoint[];
  /** [from, to] in ms. */
  domain: [number, number];
  bands: BusyBand[];
  /** Shown instead of the values and chart when set. */
  empty?: ReactNode;
}) {
  return (
    <Card title="Throughput" subtitle={empty ? undefined : subtitle}>
      {empty ?? (
        <>
          <LiveStatRow stats={stats} />
          <LiveThroughputChart data={data} domain={domain} bands={bands} />
        </>
      )}
    </Card>
  );
}
