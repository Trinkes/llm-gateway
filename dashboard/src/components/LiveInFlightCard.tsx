// [fork] W24: every call the gateway has sent upstream and not yet answered,
// with its API key, start and age. Where a backend serves one call at a time (image
// generation and edits), calls behind the first one show as queued. Always a
// table, so a first call starting or the last one ending does not move the
// charts below.
import type { InFlightEntry } from "../lib/api";
import { fmtElapsed, inFlightCounts, inFlightState } from "../lib/liveInFlight";
import { Badge, Card } from "./ui";

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function LiveInFlightCard({ entries }: { entries: InFlightEntry[] }) {
  const counts = inFlightCounts(entries);
  return (
    <Card
      title="In flight"
      subtitle={`Calls sent upstream and not answered yet · ${counts.inProgress} in progress${counts.queued > 0 ? ` · ${counts.queued} in image queue` : ""}`}
    >
      <div className="-mx-5 -my-5 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
              <th className="px-5 py-3 font-medium">API key</th>
              <th className="px-5 py-3 font-medium">Provider</th>
              <th className="px-5 py-3 font-medium">Model</th>
              <th className="px-5 py-3 font-medium">Kind</th>
              <th className="px-5 py-3 font-medium">State</th>
              <th className="px-5 py-3 font-medium">Started</th>
              <th className="px-5 py-3 text-right font-medium">Elapsed</th>
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 && (
              <tr>
                {/* Same height as a row with a badge. */}
                <td colSpan={7} className="h-12 px-5 text-gray-500">
                  Nothing in flight
                </td>
              </tr>
            )}
            {entries.map((e) => (
              <tr key={e.id} className="border-b border-gray-50 last:border-0">
                <td className="whitespace-nowrap px-5 py-3 text-gray-600">
                  {e.keyName ?? "—"}
                </td>
                <td className="px-5 py-3 font-medium">{e.provider}</td>
                <td className="px-5 py-3 text-gray-600">{e.model}</td>
                <td className="px-5 py-3">{e.label}</td>
                <td className="px-5 py-3">
                  <Badge tone={e.state === "running" ? "blue" : "amber"}>
                    {inFlightState(e)}
                  </Badge>
                </td>
                <td className="px-5 py-3 text-gray-600">
                  {fmtTime(e.startedAt)}
                </td>
                <td className="px-5 py-3 text-right tabular-nums">
                  {fmtElapsed(e.elapsedMs)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
