// [fork] W26: lines of the Live page's inference-server and system-use charts.
// The values above each chart (liveStats.ts) take their name and colour here.
import type { ChartLine } from "../components/LiveLineChart";
import type { LivePoint } from "./liveSeries";

export const REQUEST_LINES: ChartLine<LivePoint>[] = [
  { key: "activeRequests", name: "Active", color: "#3b82f6" },
  { key: "queued", name: "Queued", color: "#ef4444" },
  {
    key: "longestWaitS",
    name: "Longest wait",
    color: "#f59e0b",
    axis: "right",
    dashed: true,
  },
];

export const INFERENCE_LINES: ChartLine<LivePoint>[] = [
  { key: "kvPct", name: "KV held", color: "#8b5cf6" },
  { key: "cacheHitPct", name: "Cache hits", color: "#10b981" },
  { key: "draftPct", name: "Draft acceptance", color: "#0ea5e9" },
];

export const USAGE_LINES: ChartLine<LivePoint>[] = [
  { key: "cpuPercent", name: "CPU", color: "#ef4444" },
  { key: "ramPct", name: "RAM", color: "#10b981" },
  { key: "gpuBusyPercent", name: "GPU", color: "#f59e0b" },
  { key: "gpuMemPct", name: "GPU memory", color: "#6366f1", dashed: true },
];
