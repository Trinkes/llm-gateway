// [fork] W24: the tenant's audit log, owners/admins only.
import { AuditRow } from "../components/AuditRow";
import {
  Button,
  Card,
  EmptyState,
  Label,
  Select,
  SelectOption,
  Spinner,
} from "../components/ui";
import { AuditFacet, AuditPage as AuditPageData, apiGet } from "../lib/api";
import {
  AUDIT_PAGE_SIZES,
  AUDIT_RANGES,
  AuditFilterKey,
  AuditState,
  auditFilterOptions,
  auditParams,
  auditQuery,
  parseAuditState,
} from "../lib/auditExplorer";
import { fmtCount } from "../lib/format";
import { pageCount } from "../lib/requestExplorer";
import { RANGE_PRESETS, RangePreset, rangeWindow } from "../lib/timeRange";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

const ALL = "";

function withAll(label: string, options: SelectOption[]): SelectOption[] {
  return [{ value: ALL, label }, ...options];
}

export function AuditPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const state = parseAuditState(searchParams);
  // The window is pinned until Refresh so paging doesn't shift under the user.
  const [anchorMs, setAnchorMs] = useState(() => Date.now());
  const timeWindow = useMemo(
    () => rangeWindow(state.range, anchorMs),
    [state.range, anchorMs],
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const update = (patch: Partial<AuditState>) =>
    setSearchParams(auditParams({ ...state, ...patch }));

  const setFilter = (key: AuditFilterKey, value: string) =>
    update({
      filters: { ...state.filters, [key]: value || undefined },
      page: 1,
    });

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const entries = useQuery({
    queryKey: ["audit-log", auditQuery(state, timeWindow)],
    queryFn: () =>
      apiGet<AuditPageData>(`/api/audit?${auditQuery(state, timeWindow)}`),
    placeholderData: keepPreviousData,
  });
  const facets = useQuery({
    queryKey: ["audit-facets", timeWindow.start, timeWindow.end],
    queryFn: () =>
      apiGet<{ facets: AuditFacet[] }>(
        `/api/audit/facets?start=${timeWindow.start}&end=${timeWindow.end}`,
      ),
  });

  const options = auditFilterOptions(facets.data?.facets ?? [], state.filters);
  const total = entries.data?.total ?? 0;
  const pages = pageCount(total, state.pageSize);
  const rows = entries.data?.entries ?? [];
  const firstRow = total === 0 ? 0 : (state.page - 1) * state.pageSize + 1;
  const lastRow = Math.min(state.page * state.pageSize, total);
  const hasFilters = Object.keys(state.filters).length > 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Audit log</h1>
          <p className="text-sm text-gray-500">
            Who changed what in this organization. Click a row for its details.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setAnchorMs(Date.now())}
          loading={entries.isFetching}
        >
          {!entries.isFetching && <RefreshCw size={14} />}
          Refresh
        </Button>
      </div>

      <Card>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Label>Time range</Label>
            <Select
              value={state.range}
              onChange={(v) => update({ range: v as RangePreset, page: 1 })}
              options={RANGE_PRESETS.filter((r) =>
                AUDIT_RANGES.includes(r.value),
              ).map((r) => ({ value: r.value, label: r.label }))}
            />
          </div>
          <div>
            <Label>Action</Label>
            <Select
              value={state.filters.action ?? ALL}
              onChange={(v) => setFilter("action", v as string)}
              options={withAll("All actions", options.action)}
            />
          </div>
          <div>
            <Label>Resource</Label>
            <Select
              value={state.filters.resourceType ?? ALL}
              onChange={(v) => setFilter("resourceType", v as string)}
              options={withAll("All resources", options.resourceType)}
            />
          </div>
          <div>
            <Label>Actor</Label>
            <Select
              value={state.filters.userId ?? ALL}
              onChange={(v) => setFilter("userId", v as string)}
              options={withAll("Anyone", options.userId)}
            />
          </div>
        </div>
        {hasFilters && (
          <div className="mt-3 flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => update({ filters: {}, page: 1 })}
            >
              Clear filters
            </Button>
          </div>
        )}
      </Card>

      <Card>
        {entries.isLoading ? (
          <Spinner label="Loading audit log…" />
        ) : entries.error ? (
          <EmptyState
            title="Could not load the audit log"
            description={entries.error.message}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No matching entries"
            description={
              hasFilters
                ? "Try a wider time range or fewer filters."
                : "Nothing was changed in this time range."
            }
          />
        ) : (
          <div className="-m-5 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
                  <th className="px-5 py-3 font-medium">Time</th>
                  <th className="px-5 py-3 font-medium">Actor</th>
                  <th className="px-5 py-3 font-medium">Action</th>
                  <th className="px-5 py-3 font-medium">Resource</th>
                  <th className="px-5 py-3 font-medium">Details</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((entry) => (
                  <AuditRow
                    key={entry.id}
                    entry={entry}
                    expanded={expanded.has(entry.id)}
                    onToggle={() => toggle(entry.id)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-600">
          <span>
            {fmtCount(firstRow)}–{fmtCount(lastRow)} of {total.toLocaleString()}{" "}
            entries
          </span>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">Rows</span>
              <Select
                className="w-20"
                value={String(state.pageSize)}
                onChange={(v) => update({ pageSize: Number(v), page: 1 })}
                options={AUDIT_PAGE_SIZES.map((n) => ({
                  value: String(n),
                  label: String(n),
                }))}
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={state.page <= 1}
              onClick={() => update({ page: state.page - 1 })}
              aria-label="Previous page"
            >
              <ChevronLeft size={14} />
            </Button>
            <span className="text-xs">
              Page {state.page} of {pages}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={state.page >= pages}
              onClick={() => update({ page: state.page + 1 })}
              aria-label="Next page"
            >
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
