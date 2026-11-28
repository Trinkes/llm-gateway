// [fork] W26: the values above the Live throughput chart, and its colours.
import { fmtTps } from "./format";
import type { LiveStat } from "./liveStats";

export const DECODE_COLOR = "#f59e0b";
export const PREFILL_COLOR = "#3b82f6";

export interface ThroughputRate {
  /** Live: average of the last minute. Stored range: its average. */
  value: number | null;
  peak: number | null;
}

/** `period` says what the headline value covers, e.g. "1 min avg". */
export function throughputLiveStats(
  decode: ThroughputRate,
  prefill: ThroughputRate,
  period: string,
): LiveStat[] {
  const stat = (
    key: string,
    label: string,
    color: string,
    rate: ThroughputRate,
  ): LiveStat => ({
    key,
    label,
    color,
    value: fmtTps(rate.value),
    hint: `${period} · peak ${fmtTps(rate.peak)}`,
  });
  return [
    stat("decodeTps", "Decode", DECODE_COLOR, decode),
    stat("prefillTps", "Prefill", PREFILL_COLOR, prefill),
  ];
}
