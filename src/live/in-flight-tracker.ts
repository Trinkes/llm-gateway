// [fork] W24: register a call in its org's MetricsBuffer when it is sent
// upstream. Best effort and off the request path: a missing binding or a
// failed call only hides the call from the Live page.
import {
  metricsBufferName,
  type MetricsBuffer,
} from "../durable/metrics-buffer";
import type { InFlightCall } from "./in-flight";

type WaitUntil = { waitUntil(promise: Promise<unknown>): void };

/** Run `act` on the org's buffer in the background; no binding, no call. */
function onBuffer(
  env: Env,
  ctx: WaitUntil,
  organizationId: string,
  what: string,
  act: (stub: DurableObjectStub<MetricsBuffer>) => Promise<unknown>,
): void {
  const ns = (env as { METRICS_BUFFER?: DurableObjectNamespace<MetricsBuffer> })
    .METRICS_BUFFER;
  if (!ns) return;
  ctx.waitUntil(
    (async () => {
      await act(ns.get(ns.idFromName(metricsBufferName(organizationId))));
    })().catch((err) => console.error(`in-flight ${what} failed`, err)),
  );
}

export function trackInFlight(
  env: Env,
  ctx: WaitUntil,
  organizationId: string,
  call: InFlightCall,
): void {
  onBuffer(env, ctx, organizationId, "start", (stub) => stub.startCall(call));
}

/** End a call that returns without a request row (a setup error). */
export function untrackInFlight(
  env: Env,
  ctx: WaitUntil,
  organizationId: string,
  id: string,
): void {
  onBuffer(env, ctx, organizationId, "end", (stub) => stub.endCalls([id]));
}
