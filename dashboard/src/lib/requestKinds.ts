// [fork] W17: kind-agnostic usage formatting. Kind names, labels and units come
// from API responses; only the unit values below are switched on.
import type { SelectOption } from "../components/ui";
import { fmtCount, fmtTokens } from "./format";

/** What a request kind is measured in; null for kinds without a known unit. */
export type KindUnit =
  | "tokens"
  | "images"
  // [fork] W35: audio seconds, input characters, questions asked.
  | "seconds"
  | "characters"
  | "questions"
  | null;

/** A kind with the unit and label the API attaches to it. */
export interface KindInfo {
  kind: string;
  unit: KindUnit;
  label: string;
}

/** Per-kind totals (mirror of src/metrics/kind-usage.ts). */
export interface KindUsage extends KindInfo {
  requests: number;
  errors: number;
  units: number;
  tokensInput: number;
  tokensOutput: number;
  tokensCacheRead: number;
  costUsd: number;
  latencyAvgMs: number | null;
  busySeconds: number;
}

/** The numbers a usage string is built from; unused ones may be missing. */
export interface UsageParts {
  tokensInput?: number | null;
  tokensOutput?: number | null;
  units?: number | null;
  latencyMs?: number | null;
}

/** [fork] W35: "42 s audio", "2 min audio", "1 min 5 s audio". */
function fmtAudio(seconds: number): string {
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  const parts = [min > 0 && `${min} min`, sec > 0 && `${sec} s`];
  return `${parts.filter(Boolean).join(" ")} audio`;
}

/** [fork] W35: the title of a row's units; null when it has none to show. */
export function unitTitle(
  unit: KindUnit,
  units: number | null | undefined,
): string | null {
  if (unit === "images") return "Images";
  if (!units) return null;
  if (unit === "seconds") return "Audio";
  if (unit === "characters") return "Characters";
  return unit === "questions" ? "Questions" : null;
}

/**
 * "1.2K / 300" for tokens, "4 images" for images, [fork] W35 "42 s audio",
 * "1.2K characters" or "3 questions" when measured, "12.3 s" otherwise.
 */
export function formatUsage(unit: KindUnit, parts: UsageParts): string {
  if (unit === "tokens") {
    return `${fmtTokens(parts.tokensInput ?? 0)} / ${fmtTokens(parts.tokensOutput ?? 0)}`;
  }
  if (unit === "images") {
    const n = parts.units ?? 0;
    return `${n} ${n === 1 ? "image" : "images"}`;
  }
  // [fork] W35
  if (parts.units) {
    const { units } = parts;
    if (unit === "seconds") return fmtAudio(units);
    if (unit === "characters" || unit === "questions") {
      return `${fmtCount(units)} ${units === 1 ? unit.slice(0, -1) : unit}`;
    }
  }
  if (parts.latencyMs === null || parts.latencyMs === undefined) return "—";
  return `${(parts.latencyMs / 1000).toFixed(1)} s`;
}

/** The fields of a request row that say how its kind is measured. */
export interface RowUsageFields {
  tokens_input?: number | null;
  tokens_output?: number | null;
  units?: number | null;
  latency_ms?: number | null;
  /** The kind's unit, attached by the API. */
  kind_unit: KindUnit;
}

/** Usage text of one request-log row, by its kind's unit. */
export function formatRowUsage(row: RowUsageFields): string {
  return formatUsage(row.kind_unit, {
    tokensInput: row.tokens_input,
    tokensOutput: row.tokens_output,
    units: row.units,
    latencyMs: row.latency_ms,
  });
}

/** Usage text of a per-kind total. */
export function formatKindUsage(k: KindUsage): string {
  return formatUsage(k.unit, {
    tokensInput: k.tokensInput,
    tokensOutput: k.tokensOutput,
    units: k.units,
    latencyMs: k.busySeconds * 1000,
  });
}

/** Dropdown options for the kinds present in facet rows, by their label. */
export function kindOptions(
  facets: { kind: string; label: string }[],
): SelectOption[] {
  const labels = new Map(facets.map((f) => [f.kind, f.label] as const));
  return [...labels].map(([value, label]) => ({ value, label }));
}
