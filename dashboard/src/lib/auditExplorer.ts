/** [fork] W24: Audit page state, kept in the URL so views can be shared. */
import type { AuditFacet } from "./api";
import { parseRange, RangePreset } from "./timeRange";

export const AUDIT_RANGES: RangePreset[] = ["24h", "7d", "30d", "90d", "1y"];
export const AUDIT_PAGE_SIZES = [25, 50, 100, 200] as const;
const DEFAULT_RANGE: RangePreset = "30d";
const DEFAULT_PAGE_SIZE = 50;

/** Filter fields that map 1:1 to /api/audit query params. */
export const AUDIT_FILTER_KEYS = ["action", "resourceType", "userId"] as const;
export type AuditFilterKey = (typeof AUDIT_FILTER_KEYS)[number];

export interface AuditState {
  range: RangePreset;
  filters: Partial<Record<AuditFilterKey, string>>;
  page: number;
  pageSize: number;
}

export function parseAuditState(params: URLSearchParams): AuditState {
  const filters: Partial<Record<AuditFilterKey, string>> = {};
  for (const key of AUDIT_FILTER_KEYS) {
    const value = params.get(key);
    if (value) filters[key] = value;
  }
  const page = Math.floor(Number(params.get("page")));
  const size = Number(params.get("size"));
  return {
    range: parseRange(params.get("range"), AUDIT_RANGES, DEFAULT_RANGE),
    filters,
    page: Number.isFinite(page) && page > 1 ? page : 1,
    pageSize: (AUDIT_PAGE_SIZES as readonly number[]).includes(size)
      ? size
      : DEFAULT_PAGE_SIZE,
  };
}

/** URL params for a state; defaults are left out to keep links short. */
export function auditParams(state: AuditState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.range !== DEFAULT_RANGE) params.set("range", state.range);
  for (const key of AUDIT_FILTER_KEYS) {
    const value = state.filters[key];
    if (value) params.set(key, value);
  }
  if (state.page > 1) params.set("page", String(state.page));
  if (state.pageSize !== DEFAULT_PAGE_SIZE)
    params.set("size", String(state.pageSize));
  return params;
}

/** Query string for GET /api/audit. */
export function auditQuery(
  state: AuditState,
  window: { start: number; end: number },
): string {
  const params = new URLSearchParams({
    start: String(window.start),
    end: String(window.end),
    limit: String(state.pageSize),
    offset: String((state.page - 1) * state.pageSize),
  });
  for (const key of AUDIT_FILTER_KEYS) {
    const value = state.filters[key];
    if (value) params.set(key, value);
  }
  return params.toString();
}

export interface FacetOption {
  value: string;
  label: string;
}

function countOptions(
  counts: Map<string, { label: string; entries: number }>,
): FacetOption[] {
  return [...counts]
    .sort((a, b) => b[1].entries - a[1].entries || a[0].localeCompare(b[0]))
    .map(([value, { label, entries }]) => ({
      value,
      label: `${label} (${entries})`,
    }));
}

/** Who did it: the user's name, else email, else the raw id. */
export function actorLabel(row: {
  user_id: string;
  user_name: string | null;
  user_email: string | null;
}): string {
  return row.user_name || row.user_email || row.user_id;
}

/** Dropdown options per filter, each counted over the other selected filters. */
export function auditFilterOptions(
  facets: AuditFacet[],
  filters: AuditState["filters"],
): Record<AuditFilterKey, FacetOption[]> {
  const fieldOf: Record<AuditFilterKey, (f: AuditFacet) => string> = {
    action: (f) => f.action,
    resourceType: (f) => f.resource_type,
    userId: (f) => f.user_id,
  };
  const labelOf: Record<AuditFilterKey, (f: AuditFacet) => string> = {
    action: (f) => f.action,
    resourceType: (f) => f.resource_type,
    userId: actorLabel,
  };
  const result = {} as Record<AuditFilterKey, FacetOption[]>;
  for (const key of AUDIT_FILTER_KEYS) {
    const counts = new Map<string, { label: string; entries: number }>();
    for (const f of facets) {
      const matchesOthers = AUDIT_FILTER_KEYS.every(
        (other) =>
          other === key ||
          !filters[other] ||
          fieldOf[other](f) === filters[other],
      );
      if (!matchesOthers) continue;
      const value = fieldOf[key](f);
      const prev = counts.get(value);
      counts.set(value, {
        label: labelOf[key](f),
        entries: (prev?.entries ?? 0) + f.entries,
      });
    }
    // Keep a selected value listed even when the window holds none of it.
    const selected = filters[key];
    if (selected && !counts.has(selected)) {
      counts.set(selected, { label: selected, entries: 0 });
    }
    result[key] = countOptions(counts);
  }
  return result;
}

/** Pretty JSON for a details value; plain text stays as is. */
export function formatDetails(details: unknown): string {
  if (details === null || details === undefined) return "";
  if (typeof details === "string") return details;
  return JSON.stringify(details, null, 2);
}

/** One-line preview of a details value, cut to `max` characters. */
export function detailsPreview(details: unknown, max = 80): string {
  if (details === null || details === undefined) return "";
  const text = typeof details === "string" ? details : JSON.stringify(details);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Badge colour for an action. */
export function actionTone(action: string): "green" | "red" | "blue" | "gray" {
  if (action === "create" || action === "invite") return "green";
  if (["delete", "revoke", "remove", "cancel_invite"].includes(action))
    return "red";
  if (action === "update" || action === "rotate") return "blue";
  return "gray";
}
