// [fork] W24: one line per backend (vpc provider): the cron's health check,
// what is running or queued there now, and the last failed request (24 h).
import type { BackendStatus } from "../lib/api";
import { fmtDateTime } from "../lib/format";
import {
  backendActivity,
  backendHealth,
  fmtElapsed,
} from "../lib/liveInFlight";
import { Badge, Card, EmptyState } from "./ui";

export function LiveBackendsCard({ backends }: { backends: BackendStatus[] }) {
  return (
    <Card
      title="Backends"
      subtitle="Health from the 5-minute check · activity from calls in flight · last error in 24 h"
    >
      {backends.length === 0 ? (
        <EmptyState title="No local providers" />
      ) : (
        <ul className="-mx-5 -my-5 divide-y divide-gray-50">
          {backends.map((b) => {
            const health = backendHealth(b);
            const activity = backendActivity(b);
            return (
              <li
                key={b.provider}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm"
              >
                <span className="min-w-40 font-medium">{b.provider}</span>
                <Badge
                  tone={health.tone}
                  title={
                    b.checkedAt
                      ? `${b.binding} checked ${fmtDateTime(b.checkedAt).full}`
                      : b.binding
                  }
                >
                  {health.text}
                </Badge>
                <Badge tone={activity.tone}>{activity.text}</Badge>
                {b.longestMs !== null && (
                  <span className="text-xs text-gray-500">
                    oldest {fmtElapsed(b.longestMs)}
                  </span>
                )}
                <span
                  className="min-w-0 flex-1 truncate text-right text-xs text-gray-500"
                  title={b.lastError?.message ?? undefined}
                >
                  {b.lastError
                    ? `Last error ${b.lastError.statusCode} · ${b.lastError.model} · ${fmtDateTime(b.lastError.timestamp).full}${b.lastError.message ? ` · ${b.lastError.message}` : ""}`
                    : "No errors"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
