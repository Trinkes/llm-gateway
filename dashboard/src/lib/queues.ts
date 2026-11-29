// [fork] W31: helpers of the queue pages. Kinds, their labels and their
// defaults come from the API; nothing here names a kind.
import type {
  ConfiguredQueue,
  QueueHistory,
  QueueInput,
  QueueOutcome,
  QueueSettings,
  QueuesResponse,
  SchedulerEntry,
  SchedulerState,
} from "./api";
import { fmtMs } from "./format";
import { fmtElapsed } from "./liveInFlight";
import { fillBuckets } from "./timeRange";

/** The details page of one queue; both parts are URL-encoded. */
export function queuePath(binding: string, kind: string): string {
  return `/queues/${encodeURIComponent(binding)}/${encodeURIComponent(kind)}`;
}

/** The same queue in the API. */
export function queueApiPath(binding: string, kind: string): string {
  return `/api${queuePath(binding, kind)}`;
}

/** Settings in form order, with the ranges the API accepts. */
export const QUEUE_FIELDS: {
  field: keyof QueueSettings;
  label: string;
  min: number;
  max: number;
}[] = [
  { field: "limit", label: "Calls at once", min: 1, max: 64 },
  { field: "maxWaiting", label: "Most calls waiting", min: 1, max: 500 },
  {
    field: "keepaliveWaitS",
    label: "Longest wait with keepalives (s)",
    min: 10,
    max: 900,
  },
  {
    field: "plainWaitS",
    label: "Longest wait without keepalives (s)",
    min: 5,
    max: 90,
  },
  {
    field: "levelUpS",
    label: "Move up one level every (s)",
    min: 10,
    max: 900,
  },
  {
    field: "holdS",
    label: "Hold after the client leaves (s)",
    min: 0,
    max: 900,
  },
];

/** Form fields as typed; "" means "use the default". */
export type QueueForm = Record<keyof QueueSettings, string>;

export function toQueueForm(input: QueueInput | null): QueueForm {
  const text = (field: keyof QueueSettings) => String(input?.[field] ?? "");
  return {
    limit: text("limit"),
    maxWaiting: text("maxWaiting"),
    keepaliveWaitS: text("keepaliveWaitS"),
    plainWaitS: text("plainWaitS"),
    levelUpS: text("levelUpS"),
    holdS: text("holdS"),
  };
}

/**
 * Blank optional fields are left out. Invalid text becomes NaN, which JSON
 * sends as null and the API refuses, so it never turns into the default.
 */
export function fromQueueForm(form: QueueForm): QueueInput {
  const input: Partial<QueueSettings> = {};
  for (const { field } of QUEUE_FIELDS) {
    const text = form[field].trim();
    if (text !== "") input[field] = Number(text);
  }
  return { ...input, limit: input.limit ?? NaN };
}

/**
 * The edits after one field changed. Fields equal to the saved ones are not
 * kept, so a save does not send back values the user left alone.
 */
export function editQueueForm(
  edits: Partial<QueueForm>,
  saved: QueueForm,
  field: keyof QueueForm,
  value: string,
): Partial<QueueForm> {
  const next = { ...edits, [field]: value };
  if (value === saved[field]) delete next[field];
  return next;
}

export function findQueue(
  data: QueuesResponse,
  binding: string,
  kind: string,
): QueuesResponse["queues"][number] | undefined {
  return data.queues.find((q) => q.binding === binding && q.kind === kind);
}

/**
 * The PUT body: the edits on top of the latest saved settings, because PUT
 * replaces every field. Throws when the queue was added or removed since the
 * form was opened, so a save cannot undo that by accident.
 */
export function queueInputToSave(
  latest: QueuesResponse,
  binding: string,
  kind: string,
  edits: Partial<QueueForm>,
  isNew: boolean,
): QueueInput {
  const saved = findQueue(latest, binding, kind);
  if (saved && isNew) {
    throw new Error(
      "This queue was added in the meantime. Check its settings first.",
    );
  }
  if (!saved && !isNew) {
    throw new Error(
      "This queue was removed in the meantime. Check the settings to add it again.",
    );
  }
  return fromQueueForm({ ...toQueueForm(saved?.input ?? null), ...edits });
}

/** Saved queues after a PUT; one that could be saved is allowed. */
export function withSavedQueue(
  data: QueuesResponse,
  queue: ConfiguredQueue,
): QueuesResponse {
  const others = withoutQueue(data, queue.binding, queue.kind).queues;
  return { ...data, queues: [...others, { ...queue, allowed: true }] };
}

/** Saved queues after a DELETE. */
export function withoutQueue(
  data: QueuesResponse,
  binding: string,
  kind: string,
): QueuesResponse {
  return {
    ...data,
    queues: data.queues.filter((q) => q.binding !== binding || q.kind !== kind),
  };
}

export type QueueAvailability = "ok" | "not-connected" | "not-allowed";

export function queueAvailability(
  queue: { binding: string; allowed: boolean },
  bindings: QueuesResponse["bindings"],
): QueueAvailability {
  if (!queue.allowed) return "not-allowed";
  const binding = bindings.find((b) => b.binding === queue.binding);
  return binding && binding.providers.length > 0 ? "ok" : "not-connected";
}

/** Kinds that do not have a queue on this binding yet. */
export function freeKinds(
  binding: string,
  kinds: QueuesResponse["kinds"],
  queues: QueuesResponse["queues"],
): QueuesResponse["kinds"] {
  return kinds.filter(
    (k) => !queues.some((q) => q.binding === binding && q.kind === k.kind),
  );
}

/** Allowed bindings that can still get a queue. */
export function addableBindings(
  data: QueuesResponse,
): QueuesResponse["bindings"] {
  return data.bindings.filter(
    (b) => freeKinds(b.binding, data.kinds, data.queues).length > 0,
  );
}

/** Why this queue cannot be added; null when it can. */
export function addBlocker(
  data: QueuesResponse,
  binding: string,
  kind: string,
): string | null {
  if (!data.kinds.some((k) => k.kind === kind)) {
    return `It cannot be added: "${kind}" is not a known request kind.`;
  }
  if (!data.bindings.some((b) => b.binding === binding)) {
    return `It cannot be added: this organization may not use the binding ${binding}.`;
  }
  return null;
}

/** The API's label; an unknown kind shows its raw name. */
export function kindLabel(
  kind: string,
  kinds: QueuesResponse["kinds"] | undefined,
): string {
  return kinds?.find((k) => k.kind === kind)?.label ?? kind;
}

/** The binding's provider names, or the binding itself without any. */
export function backendName(
  binding: string,
  bindings: QueuesResponse["bindings"] | undefined,
): string {
  const providers = bindings?.find((b) => b.binding === binding)?.providers;
  return providers?.length ? providers.join(", ") : binding;
}

const OUTCOME_LABELS: Record<QueueOutcome, string> = {
  granted: "Got a place",
  timeout: "Timed out",
  full: "Queue full",
  left: "Left while waiting",
  bypassed: "Skipped queue",
};

/** Every outcome, in display order. */
export const QUEUE_OUTCOMES = Object.keys(OUTCOME_LABELS) as QueueOutcome[];

export function outcomeLabel(outcome: QueueOutcome): string {
  return OUTCOME_LABELS[outcome];
}

export function keyLabel(row: {
  apiKeyId: string | null;
  keyName: string | null;
}): string {
  if (row.keyName) return row.keyName;
  return row.apiKeyId ? "Deleted key" : "No API key";
}

export interface QueueCounts {
  running: number;
  waiting: number;
  held: number;
  /** The scheduler's limit; missing for an idle queue. */
  limit?: number;
}

/**
 * Calls in one queue. The scheduler only lists queues it has seen, so one it
 * leaves out is idle. null when the state is not known.
 */
export function queueCounts(
  state: SchedulerState | null,
  binding: string,
  kind: string,
): QueueCounts | null {
  if (!state) return null;
  return (
    state.queues.find((q) => q.binding === binding && q.kind === kind) ?? {
      running: 0,
      waiting: 0,
      held: 0,
    }
  );
}

const STATE_ORDER: SchedulerEntry["state"][] = ["running", "waiting", "held"];

/** One queue's calls: running, then waiting by position, then held. */
export function queueEntries(
  state: SchedulerState,
  binding: string,
  kind: string,
): SchedulerEntry[] {
  return state.entries
    .filter((e) => e.binding === binding && e.kind === kind)
    .sort(
      (a, b) =>
        STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) ||
        a.position - b.position,
    );
}

export function entryStateText(entry: SchedulerEntry): string {
  if (entry.state === "waiting") return `#${entry.position}`;
  return entry.state === "running" ? "Running" : "Held";
}

/**
 * Time in the current state. `nowMs` is this browser's clock and the rest is
 * the server's, so it is never below 0.
 */
export function entryElapsedMs(entry: SchedulerEntry, nowMs: number): number {
  const since =
    entry.state === "waiting"
      ? entry.arrivedAt
      : (entry.grantedAt ?? entry.arrivedAt);
  return Math.max(0, nowMs - since);
}

/** "0ms", "22.00s", "1 min 35 s"; "—" when there is no wait to show. */
export function fmtWait(ms: number | null | undefined): string {
  return typeof ms === "number" && ms >= 60_000 ? fmtElapsed(ms) : fmtMs(ms);
}

/** Wait on the chart's axis: "250 ms", "1.5 s". */
export function waitTick(ms: number): string {
  return ms < 1000
    ? `${Math.round(ms)} ms`
    : `${Number((ms / 1000).toFixed(1))} s`;
}

export interface WaitPoint {
  t: number;
  waitAvgMs: number | null;
  waitP95Ms: number | null;
}

/** One point per bucket; null waits (no granted calls) are gaps in the chart. */
export function waitPoints(history: QueueHistory): WaitPoint[] {
  return fillBuckets<WaitPoint>(
    history.series.map(({ t, waitAvgMs, waitP95Ms }) => ({
      t,
      waitAvgMs,
      waitP95Ms,
    })),
    history.start,
    history.end,
    history.bucketSeconds,
    (t) => ({ t, waitAvgMs: null, waitP95Ms: null }),
  );
}
