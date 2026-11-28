// [fork] W12: decode / prefill throughput on a real time axis. A null point
// breaks the line (paused or unsampled periods are not drawn as data).
// [fork] W24: shaded bands mark when image, audio or decision calls ran, so
// a tok/s dip can be read against the GPU work that caused it.
import { fmtTps } from "../lib/format";
import {
  LIVE_SYNC,
  axisTick,
  type ThroughputChartPoint,
} from "../lib/liveChart";
import { bandLegend, type BusyBand } from "../lib/liveInFlight";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export const DECODE_COLOR = "#f59e0b";
export const PREFILL_COLOR = "#3b82f6";

export function LiveThroughputChart({
  data,
  domain,
  bands = [],
}: {
  data: ThroughputChartPoint[];
  /** [from, to] in ms. */
  domain: [number, number];
  /** [fork] W24: busy stretches of non-token kinds, drawn behind the series. */
  bands?: BusyBand[];
}) {
  const span = domain[1] - domain[0];
  const legend = bandLegend(bands);
  return (
    <>
      <ResponsiveContainer width="100%" height={240}>
        <AreaChart
          data={data}
          margin={{ top: 5, right: 10, bottom: 0, left: -10 }}
          {...LIVE_SYNC}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={domain}
            allowDataOverflow
            tick={{ fontSize: 11 }}
            tickFormatter={(t) => axisTick(Number(t), span)}
            minTickGap={40}
          />
          {/* Prefill runs ~10x decode, so each series gets its own scale:
            decode on the left, prefill on the right, ticks in series color. */}
          <YAxis yAxisId="decode" tick={{ fontSize: 11, fill: DECODE_COLOR }} />
          <YAxis
            yAxisId="prefill"
            orientation="right"
            tick={{ fontSize: 11, fill: PREFILL_COLOR }}
          />
          <Tooltip
            formatter={(v) => fmtTps(Number(v))}
            labelFormatter={(t) => new Date(Number(t)).toLocaleString()}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {bands.map((b) => (
            <ReferenceArea
              key={`${b.key}-${b.from}`}
              yAxisId="decode"
              x1={Math.max(b.from, domain[0])}
              x2={Math.min(b.to, domain[1])}
              fill={b.color}
              fillOpacity={0.12}
              stroke="none"
              ifOverflow="hidden"
            />
          ))}
          <Area
            yAxisId="decode"
            type="linear"
            dataKey="decodeTps"
            name="Decode"
            stroke={DECODE_COLOR}
            fill="#fde68a"
            isAnimationActive={false}
            connectNulls={false}
          />
          <Area
            yAxisId="prefill"
            type="linear"
            dataKey="prefillTps"
            name="Prefill"
            stroke={PREFILL_COLOR}
            fill="#bfdbfe"
            fillOpacity={0.4}
            isAnimationActive={false}
            connectNulls={false}
          />
        </AreaChart>
      </ResponsiveContainer>
      {legend.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
          <span>Shaded: busy with</span>
          {legend.map((l) => (
            <span key={l.key} className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ backgroundColor: l.color, opacity: 0.5 }}
              />
              {l.label}
            </span>
          ))}
        </div>
      )}
    </>
  );
}
