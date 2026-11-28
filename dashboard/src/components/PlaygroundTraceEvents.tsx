// [fork] W23: a streamed reply's SSE events with their arrival time.
import {
  displayValue,
  parseJson,
  type TraceEvent,
} from "../lib/playgroundTrace";

function compact(data: string): string {
  const parsed = parseJson(data);
  return parsed === undefined ? data : JSON.stringify(displayValue(parsed));
}

export function PlaygroundTraceEvents({ events }: { events: TraceEvent[] }) {
  if (events.length === 0) {
    return <p className="text-sm text-gray-400">No events yet.</p>;
  }
  return (
    <div className="max-h-[28rem] overflow-auto rounded-md border border-gray-200">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-gray-50 text-left text-gray-500">
          <tr>
            <th className="w-12 px-2 py-1 font-medium">#</th>
            <th className="w-20 px-2 py-1 font-medium">+ms</th>
            <th className="px-2 py-1 font-medium">data</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 font-mono">
          {events.map((e, i) => (
            <tr key={i} className="align-top">
              <td className="px-2 py-1 text-gray-400">{i + 1}</td>
              <td className="px-2 py-1 text-gray-500">{e.atMs}</td>
              <td className="break-all px-2 py-1 text-gray-800">
                {compact(e.data)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
