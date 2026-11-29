// [fork] W31: one queue's history: totals, waits over time, by priority, by
// key and the latest calls. Also works for a removed queue.
import {
  apiGet,
  type QueueHistory,
  type QueueStats,
  type RequestRow,
} from "../lib/api";
import { fmtCount, fmtDateTime, fmtMs } from "../lib/format";
import {
  fmtWait,
  keyLabel,
  outcomeLabel,
  QUEUE_OUTCOMES,
  queueApiPath,
  waitPoints,
  waitTick,
} from "../lib/queues";
import { ALL_RANGES, bucketLabel } from "../lib/timeRange";
import { useTimeRange } from "../lib/useTimeRange";
import { RequestStatusBadge } from "./RequestStatusBadge";
import { TimeRangeControl } from "./TimeRangeControl";
import { Button, Card, EmptyState, Spinner, StatCard } from "./ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const HEAD_ROW =
  "border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400";

function WaitChart({ history }: { history: QueueHistory }) {
  const label = (t: unknown) => bucketLabel(Number(t), history.bucketSeconds);
  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart
        data={waitPoints(history)}
        margin={{ top: 5, right: 10, bottom: 0, left: -10 }}
      >
        <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
        <XAxis
          dataKey="t"
          tick={{ fontSize: 11 }}
          tickFormatter={label}
          interval="preserveStartEnd"
        />
        <YAxis
          tick={{ fontSize: 11 }}
          tickFormatter={(v) => waitTick(Number(v))}
        />
        <Tooltip labelFormatter={label} formatter={(v) => fmtWait(Number(v))} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        {/* Dots, so a bucket between two gaps still shows. */}
        <Line
          dataKey="waitAvgMs"
          name="Average"
          stroke="#4f46e5"
          strokeWidth={2}
          dot={{ r: 2 }}
          connectNulls={false}
          isAnimationActive={false}
        />
        <Line
          dataKey="waitP95Ms"
          name="p95"
          stroke="#f59e0b"
          strokeWidth={2}
          dot={{ r: 2 }}
          connectNulls={false}
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}

function StatsCard({
  title,
  column,
  rows,
}: {
  title: string;
  column: string;
  rows: { id: string; label: string; stats: QueueStats }[];
}) {
  return (
    <Card title={title}>
      <div className="-m-5 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className={HEAD_ROW}>
              <th className="px-5 py-3 font-medium">{column}</th>
              <th className="px-5 py-3 text-right font-medium">Calls</th>
              {QUEUE_OUTCOMES.map((o) => (
                <th key={o} className="px-5 py-3 text-right font-medium">
                  {outcomeLabel(o)}
                </th>
              ))}
              <th className="px-5 py-3 text-right font-medium">Avg wait</th>
              <th className="px-5 py-3 text-right font-medium">p95 wait</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ id, label, stats }) => (
              <tr key={id} className="border-b border-gray-50 last:border-0">
                <td className="whitespace-nowrap px-5 py-3 font-medium">
                  {label}
                </td>
                <td className="px-5 py-3 text-right">
                  {fmtCount(stats.calls)}
                </td>
                {QUEUE_OUTCOMES.map((o) => (
                  <td key={o} className="px-5 py-3 text-right text-gray-600">
                    {fmtCount(stats[o])}
                  </td>
                ))}
                <td className="whitespace-nowrap px-5 py-3 text-right">
                  {fmtWait(stats.waitAvgMs)}
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-right">
                  {fmtWait(stats.waitP95Ms)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function RecentCalls({
  rows,
  keyNames,
  onOpen,
}: {
  rows: RequestRow[];
  keyNames: Map<string | null, string | null>;
  onOpen: (id: string) => void;
}) {
  return (
    <Card
      title="Recent calls"
      subtitle={`Latest ${rows.length} in this time range`}
    >
      <div className="-m-5 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className={HEAD_ROW}>
              <th className="px-5 py-3 font-medium">Time</th>
              <th className="px-5 py-3 font-medium">API key</th>
              <th className="px-5 py-3 font-medium">Model</th>
              <th className="px-5 py-3 font-medium">Priority</th>
              <th className="px-5 py-3 font-medium">Outcome</th>
              <th className="px-5 py-3 font-medium">Wait</th>
              <th className="px-5 py-3 font-medium">Status</th>
              <th className="px-5 py-3 font-medium">Latency</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                tabIndex={0}
                title="Show this request"
                onClick={() => onOpen(r.id)}
                onKeyDown={(e) => e.key === "Enter" && onOpen(r.id)}
                className="cursor-pointer border-b border-gray-50 last:border-0 hover:bg-gray-50 focus:bg-indigo-50 focus:outline-none"
              >
                <td className="whitespace-nowrap px-5 py-3 text-gray-700">
                  {fmtDateTime(r.timestamp).full}
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-gray-600">
                  {keyLabel({
                    apiKeyId: r.api_key_id,
                    keyName: keyNames.get(r.api_key_id) ?? null,
                  })}
                </td>
                <td className="px-5 py-3 text-gray-600">{r.model || "—"}</td>
                <td className="px-5 py-3 text-gray-600">
                  {r.queue_priority ?? "—"}
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-gray-600">
                  {r.queue_outcome ? outcomeLabel(r.queue_outcome) : "—"}
                </td>
                <td className="whitespace-nowrap px-5 py-3">
                  {fmtWait(r.queue_wait_ms)}
                </td>
                <td className="px-5 py-3">
                  <RequestStatusBadge
                    status={r.status_code}
                    error={r.error_message}
                  />
                </td>
                <td className="px-5 py-3">{fmtMs(r.latency_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function HistoryBody({
  history,
  onOpen,
}: {
  history: QueueHistory;
  onOpen: (id: string) => void;
}) {
  const { totals } = history;
  if (totals.calls === 0) {
    return (
      <Card>
        <EmptyState title="No calls in this queue in this time range" />
      </Card>
    );
  }
  return (
    <>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Calls" value={fmtCount(totals.calls)} />
        <StatCard label="Average wait" value={fmtWait(totals.waitAvgMs)} />
        <StatCard label="p95 wait" value={fmtWait(totals.waitP95Ms)} />
        {QUEUE_OUTCOMES.map((o) => (
          <StatCard
            key={o}
            label={outcomeLabel(o)}
            value={fmtCount(totals[o])}
          />
        ))}
      </div>

      <Card
        title="Wait time"
        subtitle={`Calls that got a place, per ${history.bucketSeconds >= 86400 ? "day" : "hour"}`}
      >
        {totals.granted === 0 ? (
          <EmptyState title="No call got a place in this time range" />
        ) : (
          <WaitChart history={history} />
        )}
      </Card>

      <StatsCard
        title="By priority"
        column="Priority"
        rows={history.byPriority.map((stats) => ({
          id: stats.priority,
          label: stats.priority,
          stats,
        }))}
      />
      <StatsCard
        title="By API key"
        column="API key"
        rows={history.byKey.map((stats) => ({
          id: stats.apiKeyId ?? "",
          label: keyLabel(stats),
          stats,
        }))}
      />
      <RecentCalls
        rows={history.recent}
        // Every key of a recent call is in `byKey`.
        keyNames={new Map(history.byKey.map((k) => [k.apiKeyId, k.keyName]))}
        onOpen={onOpen}
      />
    </>
  );
}

export function QueueHistoryCard({
  binding,
  kind,
}: {
  binding: string;
  kind: string;
}) {
  const navigate = useNavigate();
  const time = useTimeRange(ALL_RANGES, "24h");
  const windowQuery = `from=${time.start}&to=${time.end}`;
  const history = useQuery({
    queryKey: ["queue-history", binding, kind, windowQuery],
    queryFn: () =>
      apiGet<QueueHistory>(
        `${queueApiPath(binding, kind)}/history?${windowQuery}`,
      ),
    placeholderData: keepPreviousData,
  });
  const openRequest = (id: string) =>
    navigate(
      `/requests?range=${time.range}&kind=${encodeURIComponent(kind)}&request=${encodeURIComponent(id)}`,
    );

  return (
    <section aria-label="History" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">History</h2>
          <p className="text-xs text-gray-500">
            Finished calls, up to about a minute behind.
          </p>
        </div>
        <TimeRangeControl
          time={time}
          allowed={ALL_RANGES}
          refreshing={history.isFetching}
        />
      </div>
      {history.data ? (
        <HistoryBody history={history.data} onOpen={openRequest} />
      ) : (
        <Card>
          {history.error ? (
            <EmptyState
              title="Could not load history"
              description={history.error.message}
              action={
                <Button
                  variant="secondary"
                  onClick={() => void history.refetch()}
                >
                  Try again
                </Button>
              }
            />
          ) : (
            <Spinner label="Loading history…" />
          )}
        </Card>
      )}
    </section>
  );
}
