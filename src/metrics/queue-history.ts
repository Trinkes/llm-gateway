// [fork] W31: a queue's history, from the queue_* columns of request_metrics.
import { PRIORITIES, type Priority } from "../queue/priority";
import type { QueueOutcome } from "../queue/types";
import { bucketSecondsFor } from "./key-detail";
import {
  ROW_COLUMNS,
  withKindInfo,
  type RawRow,
  type RequestLogRow,
} from "./request-log";

export interface QueueStats {
  calls: number;
  granted: number;
  timeout: number;
  full: number;
  left: number;
  bypassed: number;
  /** Granted calls only; null without any. */
  waitAvgMs: number | null;
  waitP95Ms: number | null;
}

export interface QueueHistory {
  start: number;
  end: number;
  bucketSeconds: number;
  totals: QueueStats;
  series: Array<QueueStats & { t: number }>;
  byPriority: Array<QueueStats & { priority: Priority }>;
  byKey: Array<
    QueueStats & { apiKeyId: string | null; keyName: string | null }
  >;
  /** Newest 10. */
  recent: RequestLogRow[];
}

const OUTCOMES: readonly QueueOutcome[] = [
  "granted",
  "timeout",
  "full",
  "left",
  "bypassed",
];
const RECENT_LIMIT = 10;

const SCOPE = `organization_id = ? AND queue_binding = ? AND method = ?
  AND timestamp >= ? AND timestamp < ?`;

/**
 * Counts and wait figures per group. `group` is SQL from constants in this
 * file, never from a request. The p95 is the nearest rank, like percentile.ts,
 * and `(95 * n + 99) / 100` is its ceiling in integer math (D1 binds numbers as
 * REAL, but n and rn are integers here).
 */
function statsSql(group: string, withKeyNames: boolean): string {
  const counts = OUTCOMES.map((o) => `SUM(o = '${o}') AS "${o}"`).join(", ");
  const grouped = `
    WITH r AS (
      SELECT ${group} AS g, queue_outcome AS o, queue_wait_ms AS w,
             ROW_NUMBER() OVER (PARTITION BY ${group}, queue_outcome
                                ORDER BY queue_wait_ms) AS rn,
             COUNT(*) OVER (PARTITION BY ${group}, queue_outcome) AS n
        FROM request_metrics
       WHERE ${SCOPE}
    )
    SELECT g, COUNT(*) AS calls, ${counts},
           ROUND(AVG(CASE WHEN o = 'granted' THEN w END)) AS waitAvgMs,
           MAX(CASE WHEN o = 'granted' AND rn = (95 * n + 99) / 100
                    THEN w END) AS waitP95Ms
      FROM r GROUP BY g`;
  if (!withKeyNames) return `${grouped} ORDER BY g`;
  return `SELECT s.*, k.name AS keyName FROM (${grouped}) s
          LEFT JOIN api_keys k ON k.id = s.g AND k.organization_id = ?
          ORDER BY s.calls DESC, s.g IS NULL, s.g`;
}

interface StatsRow extends QueueStats {
  g: string | number | null;
  keyName?: string | null;
}

function toStats(row: StatsRow): QueueStats {
  return {
    calls: row.calls,
    granted: row.granted,
    timeout: row.timeout,
    full: row.full,
    left: row.left,
    bypassed: row.bypassed,
    waitAvgMs: row.waitAvgMs,
    waitP95Ms: row.waitP95Ms,
  };
}

const NO_CALLS: QueueStats = {
  calls: 0,
  granted: 0,
  timeout: 0,
  full: 0,
  left: 0,
  bypassed: 0,
  waitAvgMs: null,
  waitP95Ms: null,
};

function priorityRank(priority: Priority): number {
  const rank = PRIORITIES.indexOf(priority);
  return rank === -1 ? PRIORITIES.length : rank;
}

/**
 * Five statements for one queue and window: totals, time buckets, priorities,
 * keys and the latest calls. Only `queueHistory` runs them, in one batch.
 */
export function queueHistoryStatements(
  env: Env,
  organizationId: string,
  binding: string,
  kind: string,
  start: number,
  end: number,
): D1PreparedStatement[] {
  const params = [organizationId, binding, kind, start, end];
  const bucket = bucketSecondsFor(start, end);
  const stats = (group: string, withKeyNames = false) =>
    env.DB.prepare(statsSql(group, withKeyNames)).bind(
      ...params,
      ...(withKeyNames ? [organizationId] : []),
    );
  return [
    stats("1"),
    // `%` keeps integer math; the bucket is 3600 or 86400, never input.
    stats(`timestamp - (timestamp % ${bucket})`),
    stats("queue_priority"),
    stats("api_key_id", true),
    env.DB.prepare(
      `SELECT ${ROW_COLUMNS} FROM request_metrics m
        WHERE m.organization_id = ? AND m.queue_binding = ? AND m.method = ?
          AND m.timestamp >= ? AND m.timestamp < ?
        ORDER BY m.timestamp DESC, m.id DESC LIMIT ${RECENT_LIMIT}`,
    ).bind(...params),
  ];
}

/** One D1 round trip. A window without calls gives zeros and empty lists. */
export async function queueHistory(
  env: Env,
  organizationId: string,
  binding: string,
  kind: string,
  start: number,
  end: number,
): Promise<QueueHistory> {
  const [totals, series, priorities, keys, recent] = await env.DB.batch(
    queueHistoryStatements(env, organizationId, binding, kind, start, end),
  );
  const rows = (r: D1Result) => r.results as unknown as StatsRow[];
  return {
    start,
    end,
    bucketSeconds: bucketSecondsFor(start, end),
    totals: rows(totals)[0] ? toStats(rows(totals)[0]) : NO_CALLS,
    series: rows(series).map((r) => ({ t: r.g as number, ...toStats(r) })),
    byPriority: rows(priorities)
      .map((r) => ({ priority: r.g as Priority, ...toStats(r) }))
      .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority)),
    byKey: rows(keys).map((r) => ({
      apiKeyId: r.g as string | null,
      keyName: r.keyName ?? null,
      ...toStats(r),
    })),
    recent: (recent.results as unknown as RawRow[]).map(withKindInfo),
  };
}
