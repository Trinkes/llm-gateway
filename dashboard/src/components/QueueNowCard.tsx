// [fork] W31: one queue's live calls, every 2 s. Works without the other
// sections, so it also shows calls left over in a removed queue.
import type { SchedulerEntry } from "../lib/api";
import { fmtElapsed, priorityText } from "../lib/liveInFlight";
import {
  entryElapsedMs,
  entryStateText,
  queueCounts,
  queueEntries,
} from "../lib/queues";
import { useQueueLive } from "../lib/useQueues";
import { Badge, Card, EmptyState, Spinner } from "./ui";

const STATE_TONE = {
  running: "blue",
  waiting: "amber",
  held: "gray",
} as const;

function EntriesTable({
  entries,
  nowMs,
}: {
  entries: SchedulerEntry[];
  nowMs: number;
}) {
  return (
    <div className="-m-5 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
            <th className="px-5 py-3 font-medium">State</th>
            <th className="px-5 py-3 font-medium">API key</th>
            <th className="px-5 py-3 font-medium">Model</th>
            <th className="px-5 py-3 font-medium">Priority</th>
            <th className="px-5 py-3 text-right font-medium">Time</th>
          </tr>
        </thead>
        <tbody>
          {entries.length === 0 && (
            <tr>
              {/* Same height as a row with a badge. */}
              <td colSpan={5} className="h-12 px-5 text-gray-500">
                No calls right now
              </td>
            </tr>
          )}
          {entries.map((e) => (
            <tr key={e.id} className="border-b border-gray-50 last:border-0">
              <td className="px-5 py-3">
                <Badge
                  tone={STATE_TONE[e.state]}
                  title={
                    e.state === "held"
                      ? "The client left; the place is kept until the backend should be free"
                      : undefined
                  }
                >
                  {entryStateText(e)}
                </Badge>
              </td>
              <td className="whitespace-nowrap px-5 py-3 text-gray-600">
                {e.keyName ?? "—"}
              </td>
              <td className="px-5 py-3 text-gray-600">{e.model}</td>
              <td className="whitespace-nowrap px-5 py-3 text-gray-600">
                {priorityText(e.priority, e.effectivePriority)}
              </td>
              <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums">
                {fmtElapsed(entryElapsedMs(e, nowMs))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function QueueNowCard({
  binding,
  kind,
  savedLimit,
}: {
  binding: string;
  kind: string;
  /** Missing while it loads and for a removed queue. */
  savedLimit: number | undefined;
}) {
  const { loading, state, updatedAt } = useQueueLive();
  const counts = queueCounts(state, binding, kind);
  const limit = savedLimit ?? counts?.limit;
  return (
    <Card
      title="Now"
      subtitle={
        counts &&
        `${counts.running}${limit === undefined ? "" : `/${limit}`} running · ${counts.waiting} waiting · ${counts.held} held`
      }
    >
      {loading ? (
        <Spinner label="Loading live calls…" />
      ) : state ? (
        <EntriesTable
          entries={queueEntries(state, binding, kind)}
          nowMs={updatedAt}
        />
      ) : (
        <EmptyState
          title="Live calls unavailable"
          description="The scheduler cannot be reached. Trying again every 2 s."
        />
      )}
    </Card>
  );
}
