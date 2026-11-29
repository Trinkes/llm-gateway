// [fork] W31: the RequestScheduler's tables. Every call is synchronous.
import type { StoredEntry } from "../queue/order";
import type { Priority } from "../queue/priority";
import type { ConfiguredQueue, QueueSettings } from "../queue/settings";
import type { AcquireCall } from "../queue/types";

export interface SchedulerRow extends StoredEntry {
  id: string;
  binding: string;
  kind: string;
  priority: Priority;
  keyName: string | null;
  model: string;
  label: string;
}

/** A queue's settings and its entries. */
export interface StoredQueue {
  binding: string;
  kind: string;
  settings: QueueSettings;
  entries: SchedulerRow[];
}

export class SchedulerStore {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(
      `CREATE TABLE IF NOT EXISTS queues (
        binding TEXT NOT NULL,
        kind TEXT NOT NULL,
        revision INTEGER NOT NULL,
        settings TEXT NOT NULL,
        PRIMARY KEY (binding, kind)
      )`,
    );
    sql.exec(
      `CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY,
        binding TEXT NOT NULL,
        kind TEXT NOT NULL,
        priority TEXT NOT NULL,
        key_name TEXT,
        model TEXT NOT NULL,
        label TEXT NOT NULL,
        arrived_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        granted_at INTEGER,
        claimed_at INTEGER,
        abandoned_at INTEGER
      )`,
    );
  }

  /** Ignored when older than the stored revision. */
  saveSettings(
    queue: Pick<ConfiguredQueue, "binding" | "kind" | "revision" | "settings">,
  ): void {
    this.sql.exec(
      `INSERT INTO queues (binding, kind, revision, settings)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(binding, kind) DO UPDATE
         SET revision = excluded.revision, settings = excluded.settings
         WHERE excluded.revision >= queues.revision`,
      queue.binding,
      queue.kind,
      queue.revision,
      JSON.stringify(queue.settings),
    );
  }

  /** Every queue that has entries. */
  queues(): StoredQueue[] {
    const rows = this.sql
      .exec(
        `SELECT id, binding, kind, priority, key_name AS keyName, model, label,
                arrived_at AS arrivedAt, last_seen AS lastSeen,
                granted_at AS grantedAt, claimed_at AS claimedAt,
                abandoned_at AS abandonedAt
           FROM entries`,
      )
      .toArray() as unknown as SchedulerRow[];
    return this.sql
      .exec("SELECT binding, kind, settings FROM queues ORDER BY binding, kind")
      .toArray()
      .map((q) => ({
        binding: q.binding as string,
        kind: q.kind as string,
        settings: JSON.parse(q.settings as string) as QueueSettings,
        entries: rows.filter(
          (e) => e.binding === q.binding && e.kind === q.kind,
        ),
      }))
      .filter((q) => q.entries.length > 0);
  }

  has(id: string): boolean {
    return (
      this.sql.exec("SELECT 1 FROM entries WHERE id = ?", id).toArray().length >
      0
    );
  }

  addWaiter(call: AcquireCall, nowMs: number): void {
    this.sql.exec(
      `INSERT INTO entries (id, binding, kind, priority, key_name, model,
                            label, arrived_at, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      call.id,
      call.binding,
      call.kind,
      call.priority,
      call.keyName,
      call.model,
      call.label,
      nowMs,
      nowMs,
    );
  }

  /** Only a waiter: a place is kept alive by `renew`. */
  touchWaiter(id: string, nowMs: number): void {
    this.sql.exec(
      "UPDATE entries SET last_seen = ? WHERE id = ? AND granted_at IS NULL",
      nowMs,
      id,
    );
  }

  grant(id: string, nowMs: number): void {
    this.sql.exec("UPDATE entries SET granted_at = ? WHERE id = ?", nowMs, id);
  }

  renew(id: string, nowMs: number): void {
    this.sql.exec(
      `UPDATE entries
          SET claimed_at = COALESCE(claimed_at, ?), last_seen = ?
        WHERE id = ? AND granted_at IS NOT NULL AND abandoned_at IS NULL`,
      nowMs,
      nowMs,
      id,
    );
  }

  abandon(id: string, nowMs: number): void {
    this.sql.exec(
      `UPDATE entries SET abandoned_at = ?
        WHERE id = ? AND granted_at IS NOT NULL AND abandoned_at IS NULL`,
      nowMs,
      id,
    );
  }

  remove(id: string): void {
    this.sql.exec("DELETE FROM entries WHERE id = ?", id);
  }

  /** Remove a call that cannot have been sent yet. */
  removeUnused(id: string): void {
    this.sql.exec(
      `DELETE FROM entries
        WHERE id = ? AND claimed_at IS NULL AND abandoned_at IS NULL`,
      id,
    );
  }
}
