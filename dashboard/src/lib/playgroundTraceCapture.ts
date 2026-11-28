// [fork] W23: read a copy of a gateway reply's body into its trace: SSE events
// with their arrival time, text up to a cap, or only the size of binary data.
import {
  isEventStream,
  isTextual,
  type TraceEntry,
  type TraceEvent,
} from "./playgroundTrace";
import { takeSseData } from "./sseEvents";

/** Text bodies (b64 images can be large) are kept up to this many chars. */
export const MAX_TEXT_CHARS = 2_000_000;
/** Streamed updates reach the store at most this often. */
const FLUSH_MS = 120;

export interface CaptureClock {
  /** performance.now() of the request start. */
  started: number;
  now(): number;
}

/**
 * Consume `body` and report what it held through `update`, throttled while
 * it streams and once more when it ends. Never throws.
 */
export async function captureBody(
  body: ReadableStream<Uint8Array>,
  contentType: string | null,
  clock: CaptureClock,
  aborted: () => boolean,
  update: (patch: Partial<TraceEntry>) => void,
): Promise<void> {
  const sse = isEventStream(contentType);
  const textual = sse || isTextual(contentType);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const events: TraceEvent[] = [];
  let buffer = "";
  let text = "";
  let truncated = false;
  let bytes = 0;
  let firstEventMs: number | null = null;
  let lastFlush = 0;

  const elapsed = () => Math.round(clock.now() - clock.started);
  const snapshot = (): Partial<TraceEntry> => ({
    bytes,
    firstEventMs,
    body: sse
      ? { kind: "events", events: [...events] }
      : textual
        ? { kind: "text", text, truncated }
        : { kind: "binary" },
  });

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) bytes += value.byteLength;
      if (textual) {
        const chunk = decoder.decode(value, { stream: !done });
        if (sse) {
          buffer += chunk;
          const { data, rest } = takeSseData(done ? `${buffer}\n\n` : buffer);
          buffer = rest;
          const atMs = elapsed();
          if (data.length && firstEventMs === null) firstEventMs = atMs;
          data.forEach((d) => events.push({ atMs, data: d }));
        } else if (!truncated) {
          text += chunk;
          if (text.length > MAX_TEXT_CHARS) {
            text = text.slice(0, MAX_TEXT_CHARS);
            truncated = true;
          }
        }
      }
      if (done) break;
      const now = clock.now();
      if (now - lastFlush >= FLUSH_MS) {
        lastFlush = now;
        update({ ...snapshot(), state: "streaming" });
      }
    }
    update({ ...snapshot(), totalMs: elapsed(), state: "done" });
  } catch (err) {
    update({
      ...snapshot(),
      totalMs: elapsed(),
      state: aborted() ? "stopped" : "error",
      error: aborted() ? "Stopped" : (err as Error).message || "Read failed",
    });
  }
}
