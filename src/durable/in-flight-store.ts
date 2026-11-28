// [fork] W24: the MetricsBuffer's table of calls in flight (src/live/in-flight.ts).
// A start and its end reach the DO as separate, unordered calls, so an end
// that arrives first leaves a tombstone (`ended_at`) the start then skips.
import {
  IN_FLIGHT_MAX_AGE_MS,
  IN_FLIGHT_TOMBSTONE_MS,
  type InFlightCall,
} from "../live/in-flight";

export function createInFlightTable(sql: SqlStorage): void {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS in_flight (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      key_name TEXT,
      started_at INTEGER NOT NULL,
      ended_at INTEGER
    )`,
  );
  // Shards created before the key_name column.
  const cols = sql.exec("PRAGMA table_info(in_flight)").toArray();
  if (!cols.some((c) => c.name === "key_name")) {
    sql.exec("ALTER TABLE in_flight ADD COLUMN key_name TEXT");
  }
}

/** Drop tombstones and calls too old to still be running. */
function prune(sql: SqlStorage, nowMs: number): void {
  sql.exec(
    `DELETE FROM in_flight
      WHERE (ended_at IS NOT NULL AND ended_at < ?) OR started_at < ?`,
    nowMs - IN_FLIGHT_TOMBSTONE_MS,
    nowMs - IN_FLIGHT_MAX_AGE_MS,
  );
}

/** Register a started call; ignored when its end already arrived. */
export function startInFlight(
  sql: SqlStorage,
  call: InFlightCall,
  nowMs: number,
): void {
  prune(sql, nowMs);
  sql.exec(
    `INSERT OR IGNORE INTO in_flight
       (id, provider, model, kind, label, key_name, started_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    call.id,
    call.provider,
    call.model,
    call.kind,
    call.label,
    call.keyName,
    call.startedAt,
  );
}

/** Mark calls ended (a tombstone when the start has not arrived yet). */
export function endInFlight(
  sql: SqlStorage,
  ids: string[],
  nowMs: number,
): void {
  if (ids.length === 0) return;
  prune(sql, nowMs);
  for (const id of ids) {
    sql.exec(
      `INSERT INTO in_flight (id, started_at, ended_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET ended_at = excluded.ended_at`,
      id,
      nowMs,
      nowMs,
    );
  }
}

/** Calls started and not ended, at most IN_FLIGHT_MAX_AGE_MS old. */
export function listInFlight(sql: SqlStorage, nowMs: number): InFlightCall[] {
  return sql
    .exec(
      `SELECT id, provider, model, kind, label, key_name AS keyName,
              started_at AS startedAt
         FROM in_flight
        WHERE ended_at IS NULL AND started_at >= ?
        ORDER BY started_at, id`,
      nowMs - IN_FLIGHT_MAX_AGE_MS,
    )
    .toArray() as unknown as InFlightCall[];
}
