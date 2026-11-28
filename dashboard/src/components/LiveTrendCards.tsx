// [fork] The Live page's inference-server and box charts, each with its values
// above it (live: current; stored range: averages and peaks).
import type { LivePoint } from "../lib/liveSeries";
import type { BoxStats, LiveStat } from "../lib/liveStats";
import { LiveInferenceChart } from "./LiveInferenceChart";
import { LiveQueueChart } from "./LiveQueueChart";
import { LiveStatRow } from "./LiveStatRow";
import { LiveTempChart } from "./LiveTempChart";
import { LiveUsageChart } from "./LiveUsageChart";
import { Card } from "./ui";
import type { ComponentType, ReactNode } from "react";

const KV_NOTE = "KV held includes regions kept after requests finish";

interface Trend {
  title: string;
  subtitle: string;
  stats: LiveStat[];
  Chart: ComponentType<{ data: LivePoint[]; domain: [number, number] }>;
  footer?: ReactNode;
}

export function LiveTrendCards({
  data,
  domain,
  stats,
  server,
  serverNote,
  totals,
  hostNote,
  usageFooter,
  empty,
}: {
  data: LivePoint[];
  /** [from, to] in ms. */
  domain: [number, number];
  stats: BoxStats;
  /** Binding of the inference server whose counters the first two cards show. */
  server: string | null;
  /** Subtitle of the two server cards when set (e.g. metrics unavailable). */
  serverNote?: string;
  /** The server's running totals, added to the KV and cache card. */
  totals?: string | null;
  /** Subtitle of the two box cards when set (e.g. metrics unavailable). */
  hostNote?: string;
  usageFooter?: ReactNode;
  /** Shown instead of the values and charts when set (no samples). */
  empty?: ReactNode;
}) {
  const name = server ?? "Inference server";
  const trends: Trend[] = [
    {
      title: `${name}: slots and queue`,
      subtitle:
        serverNote ?? "The server's own queue · longest wait on the right axis",
      stats: stats.requests,
      Chart: LiveQueueChart,
    },
    {
      title: `${name}: KV pool, cache and draft`,
      subtitle: serverNote ?? (totals ? `${KV_NOTE} · ${totals}` : KV_NOTE),
      stats: stats.inference,
      Chart: LiveInferenceChart,
    },
    {
      title: "System use",
      subtitle: hostNote ?? "RAM includes model files",
      stats: stats.usage,
      Chart: LiveUsageChart,
      footer: usageFooter,
    },
    {
      title: "Temperatures and power",
      subtitle: hostNote ?? "Watts on the right axis · wall is read every 10 s",
      stats: stats.temps,
      Chart: LiveTempChart,
    },
  ];
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {trends.map(({ title, subtitle, stats: values, Chart, footer }) => (
        <Card key={title} title={title} subtitle={subtitle}>
          {empty ?? (
            <>
              <LiveStatRow stats={values} />
              <Chart data={data} domain={domain} />
              {footer && <div className="mt-4">{footer}</div>}
            </>
          )}
        </Card>
      ))}
    </div>
  );
}
