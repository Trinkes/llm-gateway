// [fork] W23: the playground's traced calls, newest first.
import {
  endpointLabel,
  fmtDuration,
  traceModel,
  traceUsage,
  usageLabel,
  type TraceEntry,
} from "../lib/playgroundTrace";
import { PlaygroundTraceStatus } from "./PlaygroundTraceStatus";

export function PlaygroundTraceList({
  entries,
  selected,
  onSelect,
}: {
  entries: TraceEntry[];
  selected: number | null;
  onSelect: (id: number) => void;
}) {
  return (
    <ul className="divide-y divide-gray-100">
      {entries.map((e) => {
        const usage = traceUsage(e);
        return (
          <li key={e.id}>
            <button
              type="button"
              onClick={() => onSelect(e.id)}
              className={`block w-full px-3 py-2 text-left transition ${
                e.id === selected ? "bg-indigo-50" : "hover:bg-gray-50"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="truncate font-mono text-xs font-medium text-gray-900">
                  {endpointLabel(e.path)}
                </span>
                <span className="ml-auto shrink-0">
                  <PlaygroundTraceStatus entry={e} />
                </span>
              </div>
              <div className="mt-0.5 truncate text-xs text-gray-500">
                {traceModel(e) ?? "—"}
              </div>
              <div className="mt-0.5 flex gap-2 text-[11px] text-gray-400">
                <span>{new Date(e.startedAt).toLocaleTimeString()}</span>
                <span>· {fmtDuration(e.totalMs ?? e.firstByteMs)}</span>
                {usage && <span>· {usageLabel(usage)}</span>}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
