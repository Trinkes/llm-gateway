// [fork] W31: what the gateway and the RequestScheduler say to each other.
import type { Priority } from "./priority";
import type { QueueSettings } from "./settings";

export interface AcquireCall {
  id: string;
  binding: string;
  kind: string;
  priority: Priority;
  keyName: string | null;
  model: string;
  label: string;
  revision: number;
  settings: QueueSettings;
  /** This poll's length; the DO caps it at 20_000. */
  waitMs: number;
}

export type AcquireResult = "granted" | "waiting" | "full";

export interface SchedulerEntry {
  id: string;
  binding: string;
  kind: string;
  keyName: string | null;
  model: string;
  label: string;
  state: "running" | "waiting" | "held";
  priority: Priority;
  effectivePriority: Priority;
  /** 0 unless waiting, then 1-based. */
  position: number;
  /** Epoch ms, like `grantedAt`. */
  arrivedAt: number;
  grantedAt: number | null;
}

/** Places used = running + held. */
export interface QueueSummary {
  binding: string;
  kind: string;
  limit: number;
  running: number;
  waiting: number;
  held: number;
}

export interface SchedulerState {
  queues: QueueSummary[];
  entries: SchedulerEntry[];
}

export type QueueOutcome = "granted" | "timeout" | "full" | "left" | "bypassed";

export interface QueueResult {
  binding: string;
  waitMs: number;
  priority: Priority;
  outcome: QueueOutcome;
}
