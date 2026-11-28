// [fork] W24: one audit log row; click to expand its JSON details.
import type { AuditEntry } from "../lib/api";
import {
  actionTone,
  actorLabel,
  detailsPreview,
  formatDetails,
} from "../lib/auditExplorer";
import { fmtDateTime } from "../lib/format";
import { Badge } from "./ui";
import { ChevronDown, ChevronRight } from "lucide-react";

const COLUMNS = 5;

export function AuditRow({
  entry,
  expanded,
  onToggle,
}: {
  entry: AuditEntry;
  expanded: boolean;
  onToggle: () => void;
}) {
  const dt = fmtDateTime(entry.timestamp);
  const hasDetails = entry.details !== null && entry.details !== undefined;
  const toggle = () => hasDetails && onToggle();
  return (
    <>
      <tr
        tabIndex={hasDetails ? 0 : undefined}
        aria-expanded={hasDetails ? expanded : undefined}
        onClick={toggle}
        onKeyDown={(e) => e.key === "Enter" && toggle()}
        className={`border-b border-gray-50 last:border-0 ${
          hasDetails
            ? "cursor-pointer hover:bg-gray-50 focus:bg-indigo-50 focus:outline-none"
            : ""
        } ${expanded ? "bg-indigo-50" : ""}`}
      >
        <td className="whitespace-nowrap px-5 py-3">
          <div className="flex flex-col">
            <span className="font-medium text-gray-800">{dt.time}</span>
            <span className="text-[11px] text-gray-400">{dt.date}</span>
          </div>
        </td>
        <td className="whitespace-nowrap px-5 py-3">
          <div className="flex flex-col">
            <span className="text-gray-800">{actorLabel(entry)}</span>
            {entry.user_name && entry.user_email && (
              <span className="text-[11px] text-gray-400">
                {entry.user_email}
              </span>
            )}
          </div>
        </td>
        <td className="px-5 py-3">
          <Badge tone={actionTone(entry.action)}>{entry.action}</Badge>
        </td>
        <td className="px-5 py-3">
          <div className="flex flex-col">
            <span className="font-medium text-gray-800">
              {entry.resource_type}
            </span>
            {entry.resource_id && (
              <span className="font-mono text-[11px] text-gray-400">
                {entry.resource_id}
              </span>
            )}
          </div>
        </td>
        <td className="px-5 py-3 text-gray-600">
          {hasDetails ? (
            <span className="flex items-center gap-1.5">
              {expanded ? (
                <ChevronDown size={14} className="shrink-0" />
              ) : (
                <ChevronRight size={14} className="shrink-0" />
              )}
              <span className="block max-w-[28rem] truncate font-mono text-xs">
                {detailsPreview(entry.details)}
              </span>
            </span>
          ) : (
            "—"
          )}
        </td>
      </tr>
      {expanded && hasDetails && (
        <tr className="border-b border-gray-50 bg-gray-50">
          <td colSpan={COLUMNS} className="px-5 py-3">
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-md border border-gray-200 bg-white p-3 font-mono text-xs text-gray-700">
              {formatDetails(entry.details)}
            </pre>
          </td>
        </tr>
      )}
    </>
  );
}
