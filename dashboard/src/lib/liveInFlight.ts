// [fork] W24: helpers for the Live page's "In flight" and "Backends" cards and
// the busy bands on the throughput chart. Kinds, labels and units come from
// the API; nothing here names a model or a kind.
import type {
  BackendStatus,
  InFlightEntry,
  ModelActivity,
  Priority,
  QueueSummary,
} from "./api";
import { modelColor, modelSeriesKey } from "./liveModels";

/** "45 s", "2 min 05 s", "1 h 03 min". */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/**
 * "In progress" or "Queued #2" (the second call waiting in the gateway queue).
 * Not "Running": a chat call in progress may still be waiting for a slot in
 * the inference server's own queue.
 */
export function inFlightState(e: InFlightEntry): string {
  return e.state === "running" ? "In progress" : `Queued #${e.position}`;
}

/** [fork] W31: "low → normal" when waiting raised the level, else "high". */
export function priorityText(priority: Priority, effective: Priority): string {
  return priority === effective ? priority : `${priority} → ${effective}`;
}

/** [fork] W31: the Priority column; "—" for a call not in the scheduler. */
export function entryPriorityText(e: InFlightEntry): string {
  return e.priority && e.effectivePriority
    ? priorityText(e.priority, e.effectivePriority)
    : "—";
}

/** Calls per state, for the card's subtitle. */
export function inFlightCounts(entries: InFlightEntry[]): {
  inProgress: number;
  queued: number;
} {
  const queued = entries.filter((e) => e.state === "queued").length;
  return { inProgress: entries.length - queued, queued };
}

/**
 * Badge tone and text of a backend's activity. Queued calls wait in the
 * gateway queue, separate from the inference server's own.
 */
export function backendActivity(b: BackendStatus): {
  tone: "gray" | "blue" | "amber";
  text: string;
} {
  if (b.activity === "queued") {
    return {
      tone: "amber",
      text: `${b.running} in progress · ${b.queued} in gateway queue`,
    };
  }
  if (b.activity === "busy")
    return { tone: "blue", text: `${b.running} in progress` };
  return { tone: "gray", text: "Idle" };
}

/** Badge tone and text of a backend's last health check. */
export function backendHealth(b: BackendStatus): {
  tone: "green" | "red" | "gray";
  text: string;
} {
  if (b.health === "ok") return { tone: "green", text: "Healthy" };
  if (b.health === "down") return { tone: "red", text: "Down" };
  return { tone: "gray", text: "Not checked" };
}

/** A stretch of time one (provider, kind) was busy, in ms. */
export interface BusyBand {
  key: string;
  label: string;
  color: string;
  from: number;
  to: number;
}

/**
 * Busy stretches of every non-token kind (images, audio, decisions): the
 * finished requests' busy buckets plus the calls still in flight up to
 * `nowMs`. Token kinds are left out: the chart already draws their tok/s.
 * Touching or overlapping stretches of one key merge. Colours match the
 * Models chart.
 */
export function busyBands(
  models: ModelActivity[],
  inFlight: InFlightEntry[],
  bucketS: number,
  nowMs: number,
): BusyBand[] {
  const keys = models.map(modelSeriesKey);
  const labels = new Map<string, string>();
  const spans = new Map<string, Array<[number, number]>>();
  const add = (key: string, label: string, from: number, to: number) => {
    if (!labels.has(key)) labels.set(key, label);
    spans.set(key, [...(spans.get(key) ?? []), [from, to]]);
  };
  for (const m of models) {
    if (m.kind === null || m.unit === "tokens") continue;
    for (const p of m.busy) {
      if (p.busy > 0) {
        add(modelSeriesKey(m), m.label, p.ts * 1000, (p.ts + bucketS) * 1000);
      }
    }
  }
  for (const e of inFlight) {
    // A queued call has not started on the backend yet.
    if (e.unit === "tokens" || e.state === "queued") continue;
    add(
      `${e.provider}|${e.kind}`,
      `${e.provider} · ${e.label}`,
      e.startedAt,
      nowMs,
    );
  }
  const bands: BusyBand[] = [];
  for (const [key, list] of spans) {
    const label = labels.get(key) ?? key;
    const color = modelColor(key, keys.includes(key) ? keys : [...keys, key]);
    const sorted = list.sort((a, b) => a[0] - b[0]);
    let [from, to] = sorted[0];
    for (const [f, t] of sorted.slice(1)) {
      if (f <= to) {
        to = Math.max(to, t);
        continue;
      }
      bands.push({ key, label, color, from, to });
      [from, to] = [f, t];
    }
    bands.push({ key, label, color, from, to });
  }
  return bands.sort((a, b) => a.from - b.from || a.key.localeCompare(b.key));
}

/** One legend entry per key, in first-seen order. */
export function bandLegend(
  bands: BusyBand[],
): Array<{ key: string; label: string; color: string }> {
  const seen = new Map<string, { key: string; label: string; color: string }>();
  for (const b of bands) {
    if (!seen.has(b.key))
      seen.set(b.key, { key: b.key, label: b.label, color: b.color });
  }
  return [...seen.values()];
}

/** [fork] W31: "IMAGEGEN · Image — 1/1 places · 2 waiting · 1 held after a disconnect". */
export function queueLine(q: QueueSummary & { label: string }): string {
  const parts = [
    `${q.binding} · ${q.label} — ${q.running + q.held}/${q.limit} places`,
    `${q.waiting} waiting`,
  ];
  if (q.held > 0) parts.push(`${q.held} held after a disconnect`);
  return parts.join(" · ");
}
