// [fork] CPU, RAM, GPU and GPU memory use (%) over time.
import { USAGE_LINES } from "../lib/liveBoxLines";
import { fmtPctTick } from "../lib/liveChart";
import type { LivePoint } from "../lib/liveSeries";
import { LiveLineChart } from "./LiveLineChart";

export function LiveUsageChart({
  data,
  domain,
}: {
  data: LivePoint[];
  /** [from, to] in ms. */
  domain: [number, number];
}) {
  return (
    <LiveLineChart
      data={data}
      domain={domain}
      lines={USAGE_LINES}
      left={{ domain: [0, 100], tick: fmtPctTick }}
    />
  );
}
