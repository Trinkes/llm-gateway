// [fork] W24: one status line per backend (vpc provider) on the Live page:
// the cron's health check (W7), what the gateway has in flight there and the
// last failed request.
import type { UpstreamHealth } from "../health/upstream-health";
import type { InFlightEntry } from "./in-flight";
import type { VpcProvider } from "./provider-binding";

/** How far back the last error is looked for. */
export const LAST_ERROR_WINDOW_S = 24 * 3600;

export interface LastError {
  /** Unix seconds when the failed request finished. */
  timestamp: number;
  statusCode: number;
  kind: string;
  model: string;
  message: string | null;
}

export interface BackendStatus {
  provider: string;
  binding: string;
  health: UpstreamHealth["status"];
  /** Unix seconds of the last health check; null when never checked. */
  checkedAt: number | null;
  activity: "idle" | "busy" | "queued";
  running: number;
  queued: number;
  /** Oldest in-flight call's elapsed ms; null when idle. */
  longestMs: number | null;
  lastError: LastError | null;
}

interface LastErrorRow {
  provider: string;
  model: string;
  kind: string;
  status_code: number;
  error_message: string | null;
  timestamp: number;
}

/**
 * The latest failed request per provider since `since`, as a statement for
 * the caller's `DB.batch`. 499 (the client went away) is not a backend error.
 * SQLite returns the bare columns of the row that holds MAX(timestamp).
 */
export function lastErrorsStatement(
  env: Env,
  organizationId: string,
  providers: string[],
  since: number,
): D1PreparedStatement {
  return env.DB.prepare(
    `SELECT provider, model, method AS kind, status_code, error_message,
            MAX(timestamp) AS timestamp
       FROM request_metrics
      WHERE organization_id = ? AND timestamp >= ?
        AND status_code >= 400 AND status_code <> 499
        AND provider IN (${providers.map(() => "?").join(", ")})
      GROUP BY provider`,
  ).bind(organizationId, since, ...providers);
}

/** One status per provider, in the order `providers` lists them. */
export function backendStatuses(
  providers: VpcProvider[],
  health: UpstreamHealth[],
  inFlight: InFlightEntry[],
  errorRows: unknown[],
): BackendStatus[] {
  const healthBy = new Map(health.map((h) => [h.binding, h]));
  const errorsBy = new Map(
    (errorRows as LastErrorRow[]).map((r) => [r.provider, r]),
  );
  return providers.map(({ provider, binding }) => {
    const calls = inFlight.filter((c) => c.provider === provider);
    const queued = calls.filter((c) => c.state === "queued").length;
    const running = calls.length - queued;
    const h = healthBy.get(binding);
    const e = errorsBy.get(provider);
    return {
      provider,
      binding,
      health: h?.status ?? "unknown",
      checkedAt: h?.checkedAt ?? null,
      activity: queued > 0 ? "queued" : running > 0 ? "busy" : "idle",
      running,
      queued,
      longestMs:
        calls.length > 0 ? Math.max(...calls.map((c) => c.elapsedMs)) : null,
      lastError: e
        ? {
            timestamp: e.timestamp,
            statusCode: e.status_code,
            kind: e.kind,
            model: e.model,
            message: e.error_message,
          }
        : null,
    };
  });
}
