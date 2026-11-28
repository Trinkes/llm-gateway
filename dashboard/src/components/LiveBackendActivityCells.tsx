// [fork] W26: one request kind's rate, latency, errors and output, as the
// last cells of a row in the Live page's "Backends" table.
import type { ModelActivity } from "../lib/api";
import { fmtCount, fmtMs } from "../lib/format";
import { fmtRate, modelUsage, requestsPerMin } from "../lib/liveModels";
import { Badge } from "./ui";

export function LiveBackendActivityCells({
  activity: m,
  windowS,
}: {
  activity: ModelActivity;
  /** Length of the window the stats cover, seconds. */
  windowS: number;
}) {
  return (
    <>
      <td className="px-5 py-3">{fmtRate(requestsPerMin(m, windowS))}</td>
      <td className="px-5 py-3">{fmtMs(m.latencyAvgMs)}</td>
      <td className="px-5 py-3">
        {m.errors > 0 ? (
          <Badge tone="red">{fmtCount(m.errors)}</Badge>
        ) : (
          <span className="text-gray-400">0</span>
        )}
      </td>
      <td className="px-5 py-3 text-right text-gray-600">{modelUsage(m)}</td>
    </>
  );
}
