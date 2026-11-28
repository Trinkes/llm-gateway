// [fork] W23: one playground request at a time: timing, errors, abort and the
// request as curl. Every call is also recorded in the trace inspector, with a
// copy of the reply's body read alongside the mode's own reader.
import { buildCurl, type CurlBody } from "./playgroundCurl";
import { errorText, gatewayFetch } from "./playgroundKey";
import { mergeTrace, type TraceEntry } from "./playgroundTrace";
import { captureBody } from "./playgroundTraceCapture";
import { addTrace, patchTrace } from "./playgroundTraceStore";
import { useCallback, useRef, useState } from "react";

export interface CallMeta {
  status: number;
  /** Time to the reply's headers. */
  firstByteMs: number;
  /** Time until the body was fully read; null while it still streams. */
  totalMs: number | null;
  curl: string;
}

export interface GatewayCall {
  busy: boolean;
  error: string | null;
  meta: CallMeta | null;
  /** The reply when it succeeded; null after an error or abort. */
  send(
    path: string,
    init: RequestInit,
    curl: CurlBody,
  ): Promise<Response | null>;
  /** Mark the reply's body as fully read. */
  done(): void;
  fail(message: string): void;
  stop(): void;
  /** Signal of the request in flight, for readers that stream the body. */
  signal(): AbortSignal | undefined;
}

function updateTrace(id: number, patch: Partial<TraceEntry>): void {
  patchTrace(id, (e) => mergeTrace(e, patch));
}

function failTrace(id: number, message: string): void {
  patchTrace(id, (e) => ({
    error: e.error ?? message,
    state: message === "Stopped" ? "stopped" : "error",
  }));
}

export function useGatewayCall(): GatewayCall {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<CallMeta | null>(null);
  const abort = useRef<AbortController | null>(null);
  const started = useRef(0);
  const traceId = useRef<number | null>(null);

  const done = useCallback(() => {
    const totalMs = Math.round(performance.now() - started.current);
    setMeta((m) => (m ? { ...m, totalMs } : m));
    setBusy(false);
    abort.current = null;
  }, []);

  const failUi = useCallback((message: string) => {
    setError(message);
    setBusy(false);
    abort.current = null;
  }, []);

  const fail = useCallback(
    (message: string) => {
      if (traceId.current !== null) failTrace(traceId.current, message);
      failUi(message);
    },
    [failUi],
  );

  const send = useCallback(
    async (path: string, init: RequestInit, curl: CurlBody) => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      started.current = performance.now();
      setBusy(true);
      setError(null);
      setMeta(null);
      const id = addTrace({
        method: init.method ?? "GET",
        path,
        url: path,
        startedAt: Date.now(),
        request: curl,
        curl: "",
        state: "pending",
        status: null,
        responseHeaders: [],
        contentType: null,
        firstByteMs: null,
        firstEventMs: null,
        totalMs: null,
        bytes: 0,
        body: { kind: "none" },
        error: null,
      });
      traceId.current = id;
      const trace = (patch: Partial<TraceEntry>) => updateTrace(id, patch);
      try {
        const { res: raw, url } = await gatewayFetch(path, {
          ...init,
          signal: controller.signal,
        });
        const firstByteMs = Math.round(performance.now() - started.current);
        const href = new URL(url, window.location.origin).href;
        const curlText = buildCurl(href, curl);
        const contentType = raw.headers.get("content-type");
        trace({
          url: href,
          curl: curlText,
          status: raw.status,
          responseHeaders: [...raw.headers.entries()],
          contentType,
          firstByteMs,
          state: "streaming",
        });
        let res = raw;
        if (raw.body) {
          const [mine, copy] = raw.body.tee();
          res = new Response(mine, {
            status: raw.status,
            statusText: raw.statusText,
            headers: raw.headers,
          });
          const t0 = started.current;
          void captureBody(
            copy,
            contentType,
            { started: t0, now: () => performance.now() },
            () => controller.signal.aborted,
            trace,
          );
        } else {
          trace({ state: "done", totalMs: firstByteMs });
        }
        setMeta({
          status: res.status,
          firstByteMs,
          totalMs: null,
          curl: curlText,
        });
        if (!res.ok) {
          fail(errorText(res.status, await res.text()));
          return null;
        }
        return res;
      } catch (err) {
        const message = controller.signal.aborted
          ? "Stopped"
          : (err as Error).message || "Request failed";
        failTrace(id, message);
        // A call replaced by a newer one must not end the newer one's UI.
        if (traceId.current === id) failUi(message);
        return null;
      }
    },
    [fail, failUi],
  );

  const stop = useCallback(() => abort.current?.abort(), []);
  const signal = useCallback(() => abort.current?.signal, []);

  return { busy, error, meta, send, done, fail, stop, signal };
}
