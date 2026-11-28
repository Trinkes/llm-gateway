// [fork] W23: one traced call, laid out like OpenAI's dashboard logs: input
// and output messages on the left, properties on the right, and tabs with the
// raw request, response, stream events, headers and curl.
import {
  endpointLabel,
  fmtBytes,
  fmtDuration,
  inputMessages,
  outputRate,
  parseJson,
  requestFields,
  traceModel,
  traceOutput,
  traceParams,
  traceUsage,
  type TraceEntry,
} from "../lib/playgroundTrace";
import { PlaygroundTraceEvents } from "./PlaygroundTraceEvents";
import { PlaygroundTraceJson } from "./PlaygroundTraceJson";
import { PlaygroundTraceMessage } from "./PlaygroundTraceMessage";
import { PlaygroundTraceStatus } from "./PlaygroundTraceStatus";
import { useState, type ReactNode } from "react";

type Tab = "messages" | "request" | "response" | "events" | "headers" | "curl";

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-xs">
      <dt className="shrink-0 text-gray-500">{label}</dt>
      <dd className="min-w-0 break-all text-right font-mono text-gray-900">
        {children}
      </dd>
    </div>
  );
}

function PropGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
        {title}
      </h4>
      <dl className="divide-y divide-gray-50">{children}</dl>
    </section>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
      {children}
    </h4>
  );
}

function ResponseBody({ entry }: { entry: TraceEntry }) {
  const { body } = entry;
  if (body.kind === "none") {
    return <p className="text-sm text-gray-400">Waiting for the reply…</p>;
  }
  if (body.kind === "binary") {
    return (
      <p className="text-sm text-gray-600">
        {fmtBytes(entry.bytes)} of {entry.contentType ?? "binary data"} (not
        shown).
      </p>
    );
  }
  if (body.kind === "events") {
    const output = traceOutput(entry);
    return (
      <div className="space-y-2">
        <p className="text-xs text-gray-500">
          Streamed as {body.events.length} events (see Events). Assembled
          output:
        </p>
        <PlaygroundTraceJson value={output?.message ?? null} />
      </div>
    );
  }
  const parsed = parseJson(body.text);
  return (
    <div className="space-y-2">
      {body.truncated && (
        <p className="text-xs text-amber-700">
          Body cut at {body.text.length.toLocaleString()} characters.
        </p>
      )}
      <PlaygroundTraceJson value={parsed === undefined ? body.text : parsed} />
    </div>
  );
}

export function PlaygroundTraceDetail({ entry }: { entry: TraceEntry }) {
  const [tab, setTab] = useState<Tab>("messages");
  const inputs = inputMessages(entry);
  const output = traceOutput(entry);
  const usage = traceUsage(entry);
  const rate = outputRate(entry);
  const params = traceParams(entry);
  const model = output?.model ?? traceModel(entry);
  const requestedModel = traceModel(entry);
  const streaming = entry.body.kind === "events";

  const tabs: [Tab, string][] = [
    ["messages", "Messages"],
    ["request", "Request"],
    ["response", "Response"],
    ...(streaming
      ? ([
          [
            "events",
            `Events (${entry.body.kind === "events" ? entry.body.events.length : 0})`,
          ],
        ] as [Tab, string][])
      : []),
    ["headers", "Headers"],
    ["curl", "cURL"],
  ];

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-4 py-3">
        <span className="font-mono text-xs text-gray-500">{entry.method}</span>
        <span className="font-mono text-sm font-medium text-gray-900">
          {entry.path}
        </span>
        <PlaygroundTraceStatus entry={entry} />
        <span className="ml-auto text-xs text-gray-400">
          {new Date(entry.startedAt).toLocaleTimeString()}
        </span>
      </div>
      <nav className="flex flex-wrap gap-1 border-b border-gray-100 px-3 py-1.5">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded px-2 py-1 text-xs font-medium ${
              tab === key
                ? "bg-gray-100 text-gray-900"
                : "text-gray-500 hover:text-gray-900"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="grid min-w-0 gap-4 p-4 xl:grid-cols-[1fr_240px]">
        <div className="min-w-0 space-y-4">
          {entry.error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 break-words">
              {entry.error}
            </div>
          )}
          {tab === "messages" && (
            <>
              <section>
                <SectionTitle>Input</SectionTitle>
                <div className="space-y-3">
                  {inputs.length ? (
                    inputs.map((m, i) => (
                      <PlaygroundTraceMessage key={i} message={m} />
                    ))
                  ) : (
                    <p className="text-sm text-gray-400">No input messages.</p>
                  )}
                </div>
              </section>
              <section>
                <SectionTitle>
                  Output
                  {output?.finishReason && (
                    <span className="ml-2 font-mono normal-case text-gray-400">
                      finish_reason: {output.finishReason}
                    </span>
                  )}
                </SectionTitle>
                {output?.message ? (
                  <PlaygroundTraceMessage
                    message={
                      (entry.status ?? 0) >= 400
                        ? { ...output.message, role: "error" }
                        : output.message
                    }
                    pending={entry.state === "streaming"}
                  />
                ) : entry.body.kind === "binary" ? (
                  <p className="text-sm text-gray-600">
                    {fmtBytes(entry.bytes)} of {entry.contentType}
                  </p>
                ) : (
                  <p className="text-sm text-gray-400">
                    {entry.state === "pending" || entry.state === "streaming"
                      ? "Waiting…"
                      : "No output."}
                  </p>
                )}
              </section>
            </>
          )}
          {tab === "request" && (
            <PlaygroundTraceJson value={requestFields(entry)} />
          )}
          {tab === "response" && <ResponseBody entry={entry} />}
          {tab === "events" && entry.body.kind === "events" && (
            <PlaygroundTraceEvents events={entry.body.events} />
          )}
          {tab === "headers" && (
            <PlaygroundTraceJson
              value={Object.fromEntries(entry.responseHeaders)}
            />
          )}
          {tab === "curl" && (
            <PlaygroundTraceJson
              value={entry.curl || "(not sent yet)"}
              raw={entry.curl}
            />
          )}
        </div>

        <aside className="space-y-4 xl:border-l xl:border-gray-100 xl:pl-4">
          <PropGroup title="Properties">
            <Prop label="Endpoint">{endpointLabel(entry.path)}</Prop>
            <Prop label="Model">{model ?? "—"}</Prop>
            {requestedModel && model && requestedModel !== model && (
              <Prop label="Requested">{requestedModel}</Prop>
            )}
            <Prop label="Status">{entry.status ?? "—"}</Prop>
            <Prop label="Created">
              {new Date(entry.startedAt).toLocaleString()}
            </Prop>
          </PropGroup>
          <PropGroup title="Timing">
            <Prop label="First byte">{fmtDuration(entry.firstByteMs)}</Prop>
            {streaming && (
              <Prop label="First event">{fmtDuration(entry.firstEventMs)}</Prop>
            )}
            <Prop label="Total">{fmtDuration(entry.totalMs)}</Prop>
            <Prop label="Size">{fmtBytes(entry.bytes)}</Prop>
          </PropGroup>
          {usage && (
            <PropGroup title="Tokens">
              <Prop label="Input">{usage.input ?? "—"}</Prop>
              <Prop label="Output">{usage.output ?? "—"}</Prop>
              {usage.reasoning != null && (
                <Prop label="Reasoning">{usage.reasoning}</Prop>
              )}
              {usage.input != null && usage.output != null && (
                <Prop label="Total">{usage.input + usage.output}</Prop>
              )}
              {rate != null && (
                <Prop label="Output tok/s">{rate.toFixed(1)}</Prop>
              )}
            </PropGroup>
          )}
          {params.length > 0 && (
            <PropGroup title="Configuration">
              {params.map(([key, value]) => (
                <Prop key={key} label={key}>
                  {typeof value === "string" ? value : JSON.stringify(value)}
                </Prop>
              ))}
            </PropGroup>
          )}
        </aside>
      </div>
    </div>
  );
}
