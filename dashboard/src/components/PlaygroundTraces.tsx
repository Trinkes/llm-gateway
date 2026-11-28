// [fork] W23: trace inspector under the playground: every call made on this
// page load, with the full request, reply, stream events and timing.
import { clearTraces, useTraces } from "../lib/playgroundTraceStore";
import { PlaygroundTraceDetail } from "./PlaygroundTraceDetail";
import { PlaygroundTraceList } from "./PlaygroundTraceList";
import { Button } from "./ui";
import { Activity, ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function PlaygroundTraces() {
  const entries = useTraces();
  const [open, setOpen] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);
  const newest = entries[0]?.id ?? null;
  const lastNewest = useRef<number | null>(null);

  // A new call is selected as it starts, like a devtools network panel.
  useEffect(() => {
    if (newest !== null && newest !== lastNewest.current) setSelected(newest);
    lastNewest.current = newest;
  }, [newest]);

  const current = entries.find((e) => e.id === selected) ?? entries[0] ?? null;

  return (
    <section className="rounded-lg border border-gray-200 bg-white shadow-sm">
      <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 text-sm font-semibold text-gray-900"
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Activity size={14} /> Traces
          <span className="font-normal text-gray-400">({entries.length})</span>
        </button>
        <span className="text-xs text-gray-400">
          Every call on this page, kept until reload.
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={entries.length === 0}
          onClick={() => {
            clearTraces();
            setSelected(null);
          }}
        >
          <Trash2 size={14} /> Clear
        </Button>
      </div>
      {open &&
        (current ? (
          <div className="grid min-h-[20rem] lg:grid-cols-[260px_1fr]">
            <div className="max-h-[40rem] overflow-y-auto border-b border-gray-100 lg:border-b-0 lg:border-r">
              <PlaygroundTraceList
                entries={entries}
                selected={current.id}
                onSelect={setSelected}
              />
            </div>
            <PlaygroundTraceDetail key={current.id} entry={current} />
          </div>
        ) : (
          <p className="px-4 py-8 text-center text-sm text-gray-400">
            Calls you make show up here with their full request and reply.
          </p>
        ))}
    </section>
  );
}
