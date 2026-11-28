// [fork] W23: what the playground's trace inspector records for every call,
// and pure helpers that turn a recorded call into input messages, output,
// usage and parameters, the way OpenAI's dashboard logs show a response.
import { shorten, type CurlBody } from "./playgroundCurl";
import { imageSrc } from "./playgroundFiles";

export type TraceState = "pending" | "streaming" | "done" | "error" | "stopped";

export interface TraceEvent {
  /** Milliseconds after the request started. */
  atMs: number;
  data: string;
}

export type TraceResponseBody =
  | { kind: "none" }
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "events"; events: TraceEvent[] }
  | { kind: "binary" };

export interface TraceEntry {
  id: number;
  method: string;
  path: string;
  url: string;
  /** Epoch milliseconds. */
  startedAt: number;
  request: CurlBody;
  curl: string;
  state: TraceState;
  status: number | null;
  responseHeaders: [string, string][];
  contentType: string | null;
  firstByteMs: number | null;
  /** First SSE event, i.e. roughly time to first token. */
  firstEventMs: number | null;
  totalMs: number | null;
  bytes: number;
  body: TraceResponseBody;
  error: string | null;
}

export interface TraceUsage {
  input: number | null;
  output: number | null;
  reasoning: number | null;
}

export type MessagePart =
  | { type: "text"; text: string }
  | { type: "image"; src: string }
  | { type: "other"; value: unknown };

export interface TraceToolCall {
  id: string | null;
  name: string;
  arguments: string;
}

export interface TraceMessage {
  role: string;
  parts: MessagePart[];
  reasoning?: string;
  toolCalls?: TraceToolCall[];
  toolCallId?: string;
  name?: string;
}

export interface TraceOutput {
  message: TraceMessage | null;
  finishReason: string | null;
  model: string | null;
}

/** Request fields shown as messages or input, not as parameters. */
const CONTENT_FIELDS = new Set([
  "model",
  "messages",
  "input",
  "prompt",
  "state",
  "questions",
  "file",
  "image[]",
  "image",
  "text",
]);

/**
 * Apply a patch to a trace. A recorded error or stop is never undone: the
 * body copy keeps reading after the mode gave up, and ends as "done".
 */
export function mergeTrace(
  e: TraceEntry,
  patch: Partial<TraceEntry>,
): Partial<TraceEntry> {
  const settled = e.state === "error" || e.state === "stopped";
  const failed = !!e.error || (e.status ?? 0) >= 400;
  let state = patch.state ?? e.state;
  if (settled) state = e.state;
  else if (state === "done" && failed) state = "error";
  return { ...patch, state, error: e.error ?? patch.error ?? null };
}

export function isEventStream(contentType: string | null): boolean {
  return !!contentType && /text\/event-stream/i.test(contentType);
}

export function isTextual(contentType: string | null): boolean {
  if (!contentType) return true;
  return /json|text\/|xml|x-www-form-urlencoded/i.test(contentType);
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The request body as an object, for JSON and form requests alike. */
export function requestFields(entry: TraceEntry): Record<string, unknown> {
  if (entry.request.kind === "json") return asRecord(entry.request.value) ?? {};
  const fields: Record<string, unknown> = {};
  for (const [name, value] of entry.request.fields) {
    const shown = typeof value === "string" ? value : `@${value.fileName}`;
    const prev = fields[name];
    fields[name] =
      prev === undefined
        ? shown
        : Array.isArray(prev)
          ? [...prev, shown]
          : [prev, shown];
  }
  return fields;
}

/** Every parsed JSON payload of the reply: one per SSE event, or the body. */
export function responsePayloads(entry: TraceEntry): unknown[] {
  if (entry.body.kind === "events") {
    return entry.body.events
      .filter((e) => e.data !== "[DONE]")
      .map((e) => parseJson(e.data))
      .filter((v) => v !== undefined);
  }
  if (entry.body.kind === "text") {
    const parsed = parseJson(entry.body.text);
    return parsed === undefined ? [] : [parsed];
  }
  return [];
}

export function traceModel(entry: TraceEntry): string | null {
  const fromRequest = asString(requestFields(entry).model);
  if (fromRequest) return fromRequest;
  for (const p of responsePayloads(entry)) {
    const model = asString(asRecord(p)?.model);
    if (model) return model;
  }
  return null;
}

/** Token usage from the reply (the last payload that carries one). */
export function traceUsage(entry: TraceEntry): TraceUsage | null {
  const payloads = responsePayloads(entry);
  for (let i = payloads.length - 1; i >= 0; i--) {
    const usage = asRecord(asRecord(payloads[i])?.usage);
    if (!usage) continue;
    const details = asRecord(usage.completion_tokens_details);
    return {
      input: asNumber(usage.prompt_tokens) ?? asNumber(usage.input_tokens),
      output:
        asNumber(usage.completion_tokens) ?? asNumber(usage.output_tokens),
      reasoning: asNumber(details?.reasoning_tokens),
    };
  }
  return null;
}

/** Sampling and output parameters: every request field that is not content. */
export function traceParams(entry: TraceEntry): [string, unknown][] {
  return Object.entries(requestFields(entry)).filter(
    ([key]) => !CONTENT_FIELDS.has(key),
  );
}

function contentParts(content: unknown): MessagePart[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) {
    return content == null ? [] : [{ type: "other", value: content }];
  }
  return content.map((part): MessagePart => {
    const rec = asRecord(part);
    const text = asString(rec?.text);
    if (text !== null && (rec?.type === "text" || rec?.type === "input_text")) {
      return { type: "text", text };
    }
    const image = asRecord(rec?.image_url);
    const src = asString(image?.url) ?? asString(rec?.image_url);
    if (src) return { type: "image", src };
    return { type: "other", value: part };
  });
}

function toolCalls(value: unknown): TraceToolCall[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return value.map((call) => {
    const rec = asRecord(call);
    const fn = asRecord(rec?.function);
    return {
      id: asString(rec?.id),
      name: asString(fn?.name) ?? "",
      arguments: asString(fn?.arguments) ?? "",
    };
  });
}

function reasoningOf(rec: Record<string, unknown> | null): string | undefined {
  return (
    asString(rec?.reasoning_content) ?? asString(rec?.reasoning) ?? undefined
  );
}

function toMessage(value: unknown): TraceMessage {
  const rec = asRecord(value);
  return {
    role: asString(rec?.role) ?? "unknown",
    parts: contentParts(rec?.content),
    reasoning: reasoningOf(rec),
    toolCalls: toolCalls(rec?.tool_calls),
    toolCallId: asString(rec?.tool_call_id) ?? undefined,
    name: asString(rec?.name) ?? undefined,
  };
}

/**
 * The call's input as messages: a chat's `messages`, or the prompt/input of
 * the other endpoints as one user message.
 */
export function inputMessages(entry: TraceEntry): TraceMessage[] {
  const fields = requestFields(entry);
  if (Array.isArray(fields.messages)) return fields.messages.map(toMessage);

  const parts: MessagePart[] = [];
  for (const key of ["prompt", "input", "text", "state"]) {
    const value = fields[key];
    if (typeof value === "string") parts.push({ type: "text", text: value });
    else if (Array.isArray(value)) {
      value.forEach((v) =>
        parts.push(
          typeof v === "string"
            ? { type: "text", text: v }
            : { type: "other", value: v },
        ),
      );
    }
  }
  if (fields.questions !== undefined) {
    parts.push({ type: "other", value: fields.questions });
  }
  for (const key of ["file", "image[]", "image"]) {
    const value = fields[key];
    const files = Array.isArray(value) ? value : value ? [value] : [];
    files.forEach((f) => parts.push({ type: "text", text: `📎 ${String(f)}` }));
  }
  return parts.length ? [{ role: "user", parts }] : [];
}

/** Rebuild a chat completion's assistant message from its SSE deltas. */
function assembleStream(payloads: unknown[]): TraceOutput {
  let content = "";
  let reasoning = "";
  let finishReason: string | null = null;
  let model: string | null = null;
  const calls = new Map<number, TraceToolCall>();
  for (const p of payloads) {
    const rec = asRecord(p);
    model ??= asString(rec?.model);
    const choice = Array.isArray(rec?.choices)
      ? asRecord(rec.choices[0])
      : null;
    if (!choice) continue;
    finishReason = asString(choice.finish_reason) ?? finishReason;
    const delta = asRecord(choice.delta);
    content += asString(delta?.content) ?? "";
    reasoning += reasoningOf(delta) ?? "";
    if (Array.isArray(delta?.tool_calls)) {
      for (const raw of delta.tool_calls) {
        const tc = asRecord(raw);
        const index = asNumber(tc?.index) ?? calls.size;
        const fn = asRecord(tc?.function);
        const prev = calls.get(index) ?? { id: null, name: "", arguments: "" };
        calls.set(index, {
          id: asString(tc?.id) ?? prev.id,
          name: prev.name + (asString(fn?.name) ?? ""),
          arguments: prev.arguments + (asString(fn?.arguments) ?? ""),
        });
      }
    }
  }
  const message: TraceMessage = {
    role: "assistant",
    parts: content ? [{ type: "text", text: content }] : [],
    reasoning: reasoning || undefined,
    toolCalls: calls.size ? [...calls.values()] : undefined,
  };
  return { message, finishReason, model };
}

/**
 * A chat completion's output message, whether streamed or not; null when the
 * reply is not a chat completion (the inspector then shows its JSON).
 */
export function chatOutput(entry: TraceEntry): TraceOutput | null {
  const payloads = responsePayloads(entry);
  const chunked = payloads.some(
    (p) => asRecord(p)?.object === "chat.completion.chunk",
  );
  if (entry.body.kind === "events" && chunked) return assembleStream(payloads);
  const rec = asRecord(payloads[0]);
  const choice = Array.isArray(rec?.choices) ? asRecord(rec.choices[0]) : null;
  if (!choice?.message) return null;
  return {
    message: toMessage(choice.message),
    finishReason: asString(choice.finish_reason),
    model: asString(rec?.model),
  };
}

/**
 * The call's output as one assistant message, for every endpoint: a chat
 * completion's message, generated images, a transcription's text, or the
 * reply's JSON. Null while nothing has arrived or for binary replies.
 */
export function traceOutput(entry: TraceEntry): TraceOutput | null {
  const chat = chatOutput(entry);
  if (chat) return chat;
  const payload = asRecord(responsePayloads(entry)[0]);
  if (!payload) {
    if (entry.body.kind === "text" && entry.body.text) {
      return {
        message: {
          role: "assistant",
          parts: [{ type: "text", text: entry.body.text }],
        },
        finishReason: null,
        model: null,
      };
    }
    return null;
  }
  const model = asString(payload.model);
  let parts: MessagePart[] = [];
  if (Array.isArray(payload.data) && !payload.object) {
    const format = asString(payload.output_format) ?? undefined;
    parts = payload.data
      .map((item) =>
        imageSrc(
          (asRecord(item) ?? {}) as { b64_json?: string; url?: string },
          format,
        ),
      )
      .filter((src): src is string => src !== null)
      .map((src) => ({ type: "image" as const, src }));
  }
  const text = asString(payload.text);
  if (parts.length === 0 && text !== null) parts = [{ type: "text", text }];
  if (parts.length === 0) parts = [{ type: "other", value: payload }];
  return {
    message: { role: "assistant", parts },
    finishReason: null,
    model,
  };
}

/**
 * Output tokens per second after the first event (or byte): the decode rate
 * a client sees. Null without usage or timing.
 */
export function outputRate(entry: TraceEntry): number | null {
  const output = traceUsage(entry)?.output;
  const start = entry.firstEventMs ?? entry.firstByteMs;
  if (output == null || entry.totalMs == null || start == null) return null;
  const seconds = (entry.totalMs - start) / 1000;
  return seconds > 0 ? output / seconds : null;
}

/** Number arrays longer than this (embeddings) show only their head. */
const MAX_NUMBERS = 16;

/**
 * A value made readable for display: long strings (base64, data URLs) and
 * long number arrays (embeddings) are cut, the rest is kept.
 */
export function displayValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (
      value.length > MAX_NUMBERS &&
      value.every((v) => typeof v === "number")
    ) {
      return [...value.slice(0, 8), `…(${value.length} numbers)`];
    }
    return value.map(displayValue);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, displayValue(v)]),
    );
  }
  return shorten(value);
}

/**
 * JSON with two-space indent, except that arrays of numbers, booleans and
 * nulls stay on one line (vectors, probabilities).
 */
export function prettyJson(value: unknown, indent = ""): string {
  const inner = indent + "  ";
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    if (value.every((v) => v === null || typeof v !== "object")) {
      const flat = `[${value.map((v) => JSON.stringify(v) ?? "null").join(", ")}]`;
      if (value.every((v) => typeof v !== "string") || flat.length <= 80) {
        return flat;
      }
    }
    return `[\n${value.map((v) => inner + prettyJson(v, inner)).join(",\n")}\n${indent}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return "{}";
    return `{\n${entries
      .map(([k, v]) => `${inner}${JSON.stringify(k)}: ${prettyJson(v, inner)}`)
      .join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Token counts for a list row: `in→out`, or only input (embeddings). */
export function usageLabel(usage: TraceUsage): string {
  return usage.output == null
    ? `${usage.input ?? "?"} tok`
    : `${usage.input ?? "?"}→${usage.output} tok`;
}

/** Short label of the endpoint, e.g. `chat.completions`. */
export function endpointLabel(path: string): string {
  return path
    .replace(/^\/v1\//, "")
    .replace(/^\//, "")
    .replace(/\//g, ".");
}

export function fmtDuration(ms: number | null): string {
  if (ms == null) return "—";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
