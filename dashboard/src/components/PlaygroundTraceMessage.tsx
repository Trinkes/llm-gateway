// [fork] W23: one message of a traced call (system, user, assistant, tool),
// with its reasoning, images and tool calls.
import {
  displayValue,
  prettyJson,
  type TraceMessage,
} from "../lib/playgroundTrace";
import { Wrench } from "lucide-react";

const ROLE_STYLE: Record<string, string> = {
  system: "border-l-amber-400",
  developer: "border-l-amber-400",
  user: "border-l-indigo-400",
  assistant: "border-l-emerald-400",
  tool: "border-l-sky-400",
  error: "border-l-red-400",
};

function prettyArgs(args: string): string {
  try {
    return JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    return args;
  }
}

export function PlaygroundTraceMessage({
  message,
  pending = false,
}: {
  message: TraceMessage;
  pending?: boolean;
}) {
  const style = ROLE_STYLE[message.role] ?? "border-l-gray-300";
  const empty =
    message.parts.length === 0 && !message.toolCalls && !message.reasoning;
  return (
    <div className={`border-l-2 ${style} py-1 pl-3`}>
      <div className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
        {message.role}
        {message.name && (
          <span className="font-mono normal-case text-gray-400">
            {message.name}
          </span>
        )}
        {message.toolCallId && (
          <span className="font-mono normal-case text-gray-400">
            ← {message.toolCallId}
          </span>
        )}
      </div>
      {message.reasoning && (
        <details className="mb-2 text-xs text-gray-500">
          <summary className="cursor-pointer select-none">
            Reasoning ({message.reasoning.length} chars)
          </summary>
          <p className="mt-1 whitespace-pre-wrap">{message.reasoning}</p>
        </details>
      )}
      <div className="space-y-2 text-sm text-gray-900">
        {message.parts.map((part, i) =>
          part.type === "text" ? (
            <p key={i} className="whitespace-pre-wrap break-words">
              {part.text}
            </p>
          ) : part.type === "image" ? (
            <img
              key={i}
              src={/^(data:image\/|https?:)/.test(part.src) ? part.src : ""}
              alt=""
              className="h-24 w-24 rounded object-cover"
            />
          ) : (
            <pre
              key={i}
              className="overflow-auto whitespace-pre-wrap break-all rounded bg-gray-50 p-2 text-xs"
            >
              {prettyJson(displayValue(part.value))}
            </pre>
          ),
        )}
        {message.toolCalls?.map((call, i) => (
          <div
            key={call.id ?? i}
            className="rounded-md border border-gray-200 bg-gray-50"
          >
            <div className="flex items-center gap-1.5 border-b border-gray-200 px-2 py-1 font-mono text-xs text-gray-700">
              <Wrench size={12} /> {call.name || "(unnamed)"}
              {call.id && <span className="text-gray-400">{call.id}</span>}
            </div>
            <pre className="overflow-auto whitespace-pre-wrap break-all p-2 text-xs">
              {prettyArgs(call.arguments)}
            </pre>
          </div>
        ))}
        {empty && <p className="text-gray-400">{pending ? "…" : "(empty)"}</p>}
      </div>
    </div>
  );
}
