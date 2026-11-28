// [fork] W24: Analytics breakdown per request kind and model. Kinds run on
// very different time scales, so each gets its own latency percentiles.
import type { KindModelStat } from "../lib/api";
import { fmtCount, fmtMs, pct } from "../lib/format";
import { Badge, Card, EmptyState } from "./ui";

export function KindModelStatsCard({ stats }: { stats: KindModelStat[] }) {
  return (
    <Card
      title="By kind and model"
      subtitle="Requests, error rate and latency p50 / p95 (successful requests)"
    >
      {stats.length === 0 ? (
        <EmptyState title="No requests in this range" />
      ) : (
        <div className="-m-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
                <th className="px-5 py-3 font-medium">Kind</th>
                <th className="px-5 py-3 font-medium">Provider</th>
                <th className="px-5 py-3 font-medium">Model</th>
                <th className="px-5 py-3 font-medium">Requests</th>
                <th className="px-5 py-3 font-medium">Error rate</th>
                <th className="px-5 py-3 font-medium">p50</th>
                <th className="px-5 py-3 font-medium">p95</th>
              </tr>
            </thead>
            <tbody>
              {stats.map((s) => (
                <tr
                  key={`${s.kind}:${s.provider}:${s.model}`}
                  className="border-b border-gray-50 last:border-0"
                >
                  <td className="px-5 py-3 font-medium">{s.label}</td>
                  <td className="px-5 py-3 text-gray-600">{s.provider}</td>
                  <td className="px-5 py-3 text-gray-600">{s.model}</td>
                  <td className="px-5 py-3">{fmtCount(s.requests)}</td>
                  <td className="px-5 py-3">
                    {s.errors > 0 ? (
                      <Badge tone="red" title={`${fmtCount(s.errors)} failed`}>
                        {s.errorRate < 0.01 ? "<1%" : pct(s.errorRate)}
                      </Badge>
                    ) : (
                      <span className="text-gray-400">0%</span>
                    )}
                  </td>
                  <td className="px-5 py-3">{fmtMs(s.p50Ms)}</td>
                  <td className="px-5 py-3">{fmtMs(s.p95Ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
