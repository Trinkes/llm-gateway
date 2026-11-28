// [fork] W26: the values above a Live chart. Each dot matches its chart line,
// so the row is also the chart's legend.
import type { LiveStat } from "../lib/liveStats";

export function LiveStatRow({ stats }: { stats: LiveStat[] }) {
  return (
    <dl className="mb-4 flex flex-wrap gap-x-6 gap-y-3">
      {stats.map((s) => (
        <div key={s.key}>
          <dt className="flex items-center gap-1.5 text-xs text-gray-500">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: s.color }}
              aria-hidden
            />
            {s.label}
          </dt>
          <dd
            className={`text-lg font-semibold tabular-nums ${s.alert ? "text-red-600" : "text-gray-900"}`}
          >
            {s.value}
          </dd>
          {s.hint && (
            <dd className="text-xs tabular-nums text-gray-500">{s.hint}</dd>
          )}
        </div>
      ))}
    </dl>
  );
}
