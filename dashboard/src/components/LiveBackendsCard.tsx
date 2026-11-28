// [fork] W25/W26: one table of backends. Live mode adds the cron's health
// check, what is in progress or queued now, and the last failed request (24 h)
// to what each backend served over the window. A backend with several request
// kinds gets a row for each under its name: their units cannot be added up.
import type { BackendStatus, ModelActivity } from "../lib/api";
import { fmtDateTime } from "../lib/format";
import { backendGroups, type BackendGroup } from "../lib/liveBackends";
import {
  backendActivity,
  backendHealth,
  fmtElapsed,
} from "../lib/liveInFlight";
import { modelSeriesKey, modelsWindowS } from "../lib/liveModels";
import { LiveBackendActivityCells } from "./LiveBackendActivityCells";
import { LiveLastError } from "./LiveLastError";
import { Badge, Card, EmptyState } from "./ui";
import { Fragment } from "react";

const ROW = "border-b border-gray-50 align-top last:border-0";
const HEAD = "px-5 py-3 font-medium";

function StatusCells({ status: b }: { status: BackendStatus | null }) {
  if (!b) {
    return (
      <>
        <td className="px-5 py-3 text-gray-400">—</td>
        <td className="px-5 py-3 text-gray-400">—</td>
      </>
    );
  }
  const health = backendHealth(b);
  const activity = backendActivity(b);
  return (
    <>
      <td className="px-5 py-3">
        <Badge
          tone={health.tone}
          title={
            b.checkedAt ? `checked ${fmtDateTime(b.checkedAt).full}` : undefined
          }
        >
          {health.text}
        </Badge>
      </td>
      <td className="px-5 py-3">
        <Badge tone={activity.tone}>{activity.text}</Badge>
      </td>
    </>
  );
}

function GroupRows({
  group: { provider, status, activities },
  live,
  windowS,
}: {
  group: BackendGroup;
  live: boolean;
  windowS: number;
}) {
  const single = activities.length === 1 ? activities[0] : null;
  return (
    <Fragment>
      <tr className={ROW}>
        <td className="px-5 py-3 font-medium">
          {single?.label ?? provider}
          {status && (
            <div className="text-xs font-normal text-gray-500">
              {status.binding}
              {status.longestMs !== null &&
                ` · oldest call ${fmtElapsed(status.longestMs)}`}
            </div>
          )}
          {status?.lastError && <LiveLastError error={status.lastError} />}
        </td>
        {live && <StatusCells status={status} />}
        {single ? (
          <LiveBackendActivityCells activity={single} windowS={windowS} />
        ) : (
          <td colSpan={4} />
        )}
      </tr>
      {!single &&
        activities.map((m) => (
          <tr key={modelSeriesKey(m)} className={ROW}>
            <td
              className="py-3 pl-10 pr-5 text-gray-600"
              colSpan={live ? 3 : 1}
            >
              {m.label}
            </td>
            <LiveBackendActivityCells activity={m} windowS={windowS} />
          </tr>
        ))}
    </Fragment>
  );
}

export function LiveBackendsCard({
  backends,
  models,
  bucketS,
}: {
  /** Current status; left out for a stored range. */
  backends?: BackendStatus[];
  models: ModelActivity[];
  /** Width of one busy point; the rates cover the points there are. */
  bucketS: number;
}) {
  const live = backends !== undefined;
  const groups = backendGroups(backends ?? [], models);
  const windowS = modelsWindowS(models, bucketS);
  return (
    <Card
      title="Backends"
      subtitle={
        live
          ? "Health from the 5-minute check · now = calls sent by the gateway · rates from requests finished in the last 10 min"
          : "From requests finished in the range"
      }
    >
      {groups.length === 0 ? (
        <EmptyState title="No local providers" />
      ) : (
        <div className="-mx-5 -my-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
                <th className={HEAD}>Backend</th>
                {live && <th className={HEAD}>Health</th>}
                {live && <th className={HEAD}>Now</th>}
                <th className={HEAD}>Requests/min</th>
                <th className={HEAD}>Avg latency</th>
                <th className={HEAD}>{live ? "Errors (10 min)" : "Errors"}</th>
                <th className={`${HEAD} text-right`}>Output</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <GroupRows
                  key={g.provider}
                  group={g}
                  live={live}
                  windowS={windowS}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
