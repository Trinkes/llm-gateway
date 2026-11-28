// [fork] W23: a traced call's state as a badge: HTTP status once known.
import type { TraceEntry } from "../lib/playgroundTrace";
import { Badge } from "./ui";
import { Loader2 } from "lucide-react";

export function PlaygroundTraceStatus({ entry }: { entry: TraceEntry }) {
  if (entry.state === "pending") {
    return (
      <Badge tone="gray">
        <Loader2 size={10} className="animate-spin" /> sending
      </Badge>
    );
  }
  if (entry.state === "stopped") return <Badge tone="amber">stopped</Badge>;
  const tone =
    entry.state === "error" || (entry.status ?? 0) >= 400 ? "red" : "green";
  return (
    <Badge tone={tone}>
      {entry.state === "streaming" && (
        <Loader2 size={10} className="animate-spin" />
      )}
      {entry.status ?? "error"}
    </Badge>
  );
}
