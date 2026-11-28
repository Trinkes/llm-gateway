// [fork] W12: lines of the Live temperature and power chart.
// [fork] W14: wall-meter watts beside the APU's. The plug is read every 10 s,
// so live the two are from different moments: their gap is not the non-APU draw.
import type { ChartLine } from "../components/LiveLineChart";
import type { LivePoint } from "./liveSeries";

export const TEMP_LINES: ChartLine<LivePoint>[] = [
  { key: "cpuTempC", name: "CPU", color: "#ef4444" },
  { key: "gpuTempC", name: "GPU", color: "#f59e0b" },
  { key: "ssdTempC", name: "SSD", color: "#10b981" },
  {
    key: "gpuPowerW",
    name: "APU",
    color: "#6366f1",
    axis: "right",
    dashed: true,
  },
  {
    key: "wallPowerW",
    name: "Wall",
    color: "#0ea5e9",
    axis: "right",
    dashed: true,
  },
];
