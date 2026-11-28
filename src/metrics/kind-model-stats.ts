// [fork] W24: Analytics breakdown per request kind and model: requests, error
// rate and latency percentiles. Kinds differ by orders of magnitude (a chat
// reply in seconds, an image edit in over a minute), so per-provider
// latency alone hides them. One query; grouping and percentiles in code.
import { percentile } from "./percentile";
import { kindInfo, type KindUnit } from "./request-kinds";

export interface KindModelStat {
  kind: string;
  unit: KindUnit;
  label: string;
  provider: string;
  model: string;
  requests: number;
  errors: number;
  /** errors / requests. */
  errorRate: number;
  /** Over successful requests; null without any. */
  p50Ms: number | null;
  p95Ms: number | null;
}

interface Row {
  provider: string;
  model: string;
  kind: string;
  status_code: number;
  latency_ms: number;
}

/** Rows of `[start, end)` for the org (optionally one provider), sorted by latency. */
export function kindModelRowsStatement(
  env: Env,
  organizationId: string,
  start: number,
  end: number,
  provider?: string,
): D1PreparedStatement {
  const scoped = provider ? "AND provider = ?" : "";
  return env.DB.prepare(
    `SELECT provider, model, method AS kind, status_code, latency_ms
       FROM request_metrics
      WHERE organization_id = ? AND timestamp >= ? AND timestamp < ? ${scoped}
      ORDER BY latency_ms`,
  ).bind(organizationId, start, end, ...(provider ? [provider] : []));
}

/** One stat per (kind, provider, model), busiest first. */
export function kindModelStats(rows: unknown[]): KindModelStat[] {
  const groups = new Map<
    string,
    { row: Row; requests: number; errors: number; ok: number[] }
  >();
  for (const r of rows as Row[]) {
    const key = [r.kind, r.provider, r.model].join("\u0000");
    const g = groups.get(key) ?? { row: r, requests: 0, errors: 0, ok: [] };
    g.requests += 1;
    if (r.status_code >= 400) g.errors += 1;
    else g.ok.push(r.latency_ms);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map(({ row, requests, errors, ok }) => {
      // Rows arrive sorted by latency, so each group's list is sorted too.
      const info = kindInfo(row.kind);
      return {
        kind: row.kind,
        unit: info.unit,
        label: info.label,
        provider: row.provider,
        model: row.model,
        requests,
        errors,
        errorRate: errors / requests,
        p50Ms: ok.length > 0 ? percentile(ok, 0.5) : null,
        p95Ms: ok.length > 0 ? percentile(ok, 0.95) : null,
      };
    })
    .sort(
      (a, b) =>
        b.requests - a.requests ||
        a.kind.localeCompare(b.kind) ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model),
    );
}
