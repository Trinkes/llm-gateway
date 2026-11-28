// [fork] KV pool, prompt cache hits and draft acceptance (%), over time.
import { INFERENCE_LINES } from "../lib/liveBoxLines";
import { fmtPctTick } from "../lib/liveChart";
import type { LivePoint } from "../lib/liveSeries";
import { LiveLineChart } from "./LiveLineChart";

export function LiveInferenceChart({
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
      lines={INFERENCE_LINES}
      left={{ domain: [0, 100], tick: fmtPctTick }}
    />
  );
}
