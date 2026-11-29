// [fork] W31: reach an organization's RequestScheduler. Reads and settings are
// best effort: a scheduler problem must not fail the page or the save.
import type { RequestScheduler } from "../durable/request-scheduler";
import type { ConfiguredQueue } from "./settings";
import type { SchedulerState } from "./types";

const TIMEOUT_MS = 2_000;

/** Always a new stub: one that threw can keep failing. */
export function schedulerStub(
  env: Env,
  organizationId: string,
): DurableObjectStub<RequestScheduler> | null {
  const ns = (
    env as { REQUEST_SCHEDULER?: DurableObjectNamespace<RequestScheduler> }
  ).REQUEST_SCHEDULER;
  return ns ? ns.get(ns.idFromName(`org:${organizationId}`)) : null;
}

async function withTimeout<T>(rpc: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`No answer after ${TIMEOUT_MS} ms`)),
      TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([rpc, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** null without the binding, after an error or after 2 s. */
export async function readSchedulerState(
  env: Env,
  organizationId: string,
): Promise<SchedulerState | null> {
  try {
    const stub = schedulerStub(env, organizationId);
    return stub && (await withTimeout(stub.state()));
  } catch (err) {
    console.error("RequestScheduler state read failed", err);
    return null;
  }
}

/** Never throws: the queue's next new call brings the settings anyway. */
export async function configureQueue(
  env: Env,
  organizationId: string,
  queue: ConfiguredQueue,
): Promise<void> {
  try {
    const stub = schedulerStub(env, organizationId);
    if (!stub) throw new Error("No REQUEST_SCHEDULER binding");
    await withTimeout(stub.configure(queue));
  } catch (err) {
    console.error("RequestScheduler configure failed", err);
  }
}
