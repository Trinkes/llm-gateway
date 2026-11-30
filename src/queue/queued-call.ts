// [fork] W31: the only code that queues a call. It gets a place, sends the
// call, keeps the place alive and gives it back once, when the reply ends.
import { trackInFlight, untrackInFlight } from "../live/in-flight-tracker";
import type { ChatAttempt } from "../metrics/request-logger";
import { newUuid } from "../utils/crypto";
import type { Priority } from "./priority";
import { QueueRefusedError } from "./queue-refused-error";
import { schedulerStub } from "./scheduler-client";
import type { ConfiguredQueue } from "./settings";
import type { AcquireResult, QueueOutcome } from "./types";

const POLL_MS = 20_000;
const RPC_TIMEOUT_MS = 25_000;
const RENEW_MS = 20_000;
// A granted place is lost if no renewal works within this time.
const CLAIM_MS = 15_000;
const CLAIM_RETRY_MS = 5_000;

export interface QueuedCallInput {
  env: Env;
  ctx: { waitUntil(promise: Promise<unknown>): void };
  /** null: send straight away, no RPC. */
  queue: ConfiguredQueue | null;
  /** The result is saved to `attempt.queue`. */
  attempt: ChatAttempt;
  priority: Priority;
  keyName: string | null;
  label: string;
  waitLimitMs: number;
  /** Aborted when the route sees the client leave. */
  signal: AbortSignal;
}

/** How one `acquire` ended; the last three leave it open. */
type PollEnd =
  AcquireResult | "failed" | "noBinding" | "stopped" | "limit" | "hung";

export class QueuedCall {
  /** Resolves just before the call is sent; never settles if it is not. */
  readonly sent: Promise<void>;
  private markSent!: () => void;

  private readonly id: string;
  /**
   * `placed`: it has a place to give back. `ended`: there is nothing left to
   * give back, so no other RPC may follow (it could free a held place).
   */
  private state: "waiting" | "placed" | "ended" = "waiting";

  /** The client left, or the route gave up, before the call had a place. */
  private stopped = false;
  private readonly whenStopped: Promise<void>;
  private stopWaiting!: () => void;

  private renewTimer?: ReturnType<typeof setInterval>;
  private readonly onAbort = () => this.abandon();

  constructor(private readonly input: QueuedCallInput) {
    this.id = input.attempt.inFlightId ?? newUuid();
    this.sent = new Promise((resolve) => {
      this.markSent = resolve;
    });
    this.whenStopped = new Promise((resolve) => {
      this.stopWaiting = resolve;
    });
  }

  /** Throws QueueRefusedError. The returned body gives the place back when it ends. */
  async run(send: () => Promise<Response>): Promise<Response> {
    const { queue, signal } = this.input;
    if (!queue) {
      this.markSent();
      await this.sent; // Whoever waits for it goes first; same below.
      return send();
    }

    signal.addEventListener("abort", this.onAbort, { once: true });
    if (signal.aborted) this.abandon();
    const outcome = await this.waitForPlace(queue);
    if (outcome !== "granted" && outcome !== "bypassed") {
      throw new QueueRefusedError(outcome);
    }
    try {
      await this.sent;
      return this.releaseAtEnd(await send());
    } catch (err) {
      this.release();
      throw err;
    }
  }

  /** The call is over. Before it has a place, this only stops the wait. */
  release(): void {
    this.giveBack("release");
  }

  /** The client left. Before the call has a place, this only stops the wait. */
  abandon(): void {
    this.giveBack("abandon");
  }

  private giveBack(rpc: "release" | "abandon"): void {
    if (this.state === "placed") {
      this.end();
      this.notify(rpc);
    } else if (this.state === "waiting") {
      // `waitForPlace` then sends `leave`, if there is anything to leave.
      this.stopped = true;
      this.stopWaiting();
    }
  }

  private end(): void {
    this.state = "ended";
    clearInterval(this.renewTimer);
    this.input.signal.removeEventListener("abort", this.onAbort);
  }

  /** In the background, so a slow or failed RPC never changes the reply. */
  private notify(rpc: "release" | "abandon" | "leave"): void {
    const { env, ctx, attempt } = this.input;
    ctx.waitUntil(
      (async () => {
        await schedulerStub(env, attempt.organizationId)?.[rpc](this.id);
      })().catch((err) => console.error(`RequestScheduler ${rpc} failed`, err)),
    );
  }

  private async waitForPlace(queue: ConfiguredQueue): Promise<QueueOutcome> {
    const startedAt = Date.now();
    const deadline = startedAt + this.input.waitLimitMs;
    // Synchronous, so a client that leaves finds the call unsent or sent, with
    // nothing in between.
    const settle = (outcome: QueueOutcome): QueueOutcome => {
      this.input.attempt.queue = {
        binding: queue.binding,
        waitMs: Math.max(0, Date.now() - startedAt),
        priority: this.input.priority,
        outcome,
      };
      if (outcome === "granted") {
        this.state = "placed";
        this.startRenewals();
      } else {
        this.end();
      }
      if (outcome === "bypassed") this.detachFromScheduler();
      if (outcome === "granted" || outcome === "bypassed") this.markSent();
      return outcome;
    };

    if (this.stopped) return settle("left");
    let failedBefore = false;
    for (;;) {
      const end = await this.poll(queue, deadline - Date.now());
      let outcome: QueueOutcome;
      if (this.stopped) {
        outcome = "left";
      } else if (end === "limit" || Date.now() >= deadline) {
        outcome = "timeout";
      } else if (end === "granted" || end === "full") {
        return settle(end);
      } else if (end === "waiting") {
        failedBefore = false;
        continue;
      } else if (end === "failed" && !failedBefore) {
        failedBefore = true;
        continue;
      } else {
        outcome = "bypassed";
      }
      settle(outcome);
      this.notify("leave");
      return outcome;
    }
  }

  /**
   * Gives the Live page's entry a new id. The scheduler may still have this
   * call under the old one, and would report it as lost while it runs.
   */
  private detachFromScheduler(): void {
    const { env, ctx, attempt, keyName, label } = this.input;
    const oldId = attempt.inFlightId;
    if (!oldId) return;
    attempt.inFlightId = newUuid();
    trackInFlight(env, ctx, attempt.organizationId, {
      id: attempt.inFlightId,
      provider: attempt.provider,
      model: attempt.model,
      kind: attempt.method,
      label,
      keyName,
      startedAt: attempt.startedAt,
    });
    untrackInFlight(env, ctx, attempt.organizationId, oldId);
  }

  /** One `acquire`, until it answers or there is a reason to give up on it. */
  private async poll(
    queue: ConfiguredQueue,
    timeLeftMs: number,
  ): Promise<PollEnd> {
    const acquired = this.acquire(queue, Math.min(POLL_MS, timeLeftMs));
    // One timer: two that end together could turn the wait limit into "hung".
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"limit" | "hung">((resolve) => {
      timer =
        timeLeftMs <= RPC_TIMEOUT_MS
          ? setTimeout(() => resolve("limit"), timeLeftMs)
          : setTimeout(() => resolve("hung"), RPC_TIMEOUT_MS);
    });
    const end = await Promise.race([
      acquired,
      timedOut,
      this.whenStopped.then(() => "stopped" as const),
    ]);
    clearTimeout(timer);

    if (end === "hung") {
      console.error(
        `RequestScheduler acquire: no answer after ${RPC_TIMEOUT_MS} ms`,
      );
    }
    if (end === "stopped" || end === "limit" || end === "hung") {
      // The first `leave` can arrive before this `acquire` adds the call.
      this.input.ctx.waitUntil(
        acquired.then((late) => {
          if (late === "granted" || late === "waiting") this.notify("leave");
        }),
      );
    }
    return end;
  }

  /** Never rejects. */
  private async acquire(
    queue: ConfiguredQueue,
    waitMs: number,
  ): Promise<AcquireResult | "failed" | "noBinding"> {
    const { env, attempt, priority, keyName, label } = this.input;
    try {
      const stub = schedulerStub(env, attempt.organizationId);
      if (!stub) {
        console.error("No REQUEST_SCHEDULER binding");
        return "noBinding";
      }
      return await stub.acquire({
        id: this.id,
        binding: queue.binding,
        kind: queue.kind,
        priority,
        keyName,
        model: attempt.model,
        label,
        revision: queue.revision,
        settings: queue.settings,
        waitMs,
      });
    } catch (err) {
      console.error("RequestScheduler acquire failed", err);
      return "failed";
    }
  }

  /** Nothing waits for a renewal, and a failed one never stops the call. */
  private startRenewals(): void {
    const { env, attempt } = this.input;
    let claimed = false;
    const renew = async () => {
      try {
        await schedulerStub(env, attempt.organizationId)?.renew(this.id);
        claimed = true;
      } catch (err) {
        console.error("RequestScheduler renew failed", err);
      }
    };
    void renew();
    let elapsedMs = 0;
    this.renewTimer = setInterval(() => {
      elapsedMs += CLAIM_RETRY_MS;
      const claiming = !claimed && elapsedMs < CLAIM_MS;
      if (claiming || elapsedMs % RENEW_MS === 0) void renew();
    }, CLAIM_RETRY_MS);
  }

  /** Give the place back when the reply's body ends, fails or is cancelled. */
  private releaseAtEnd(response: Response): Response {
    if (this.state === "ended") return response;
    const { body, ok, status } = response;
    if (!ok || !body || status === 204 || status === 205) {
      this.release();
      return response;
    }
    const reader = body.getReader();
    let cancelled = false;
    const wrapped = new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          let chunk: ReadableStreamReadResult<Uint8Array>;
          try {
            chunk = await reader.read();
          } catch (err) {
            this.release();
            throw err; // Fails the wrapped body the same way.
          }
          if (cancelled) return; // Already closed.
          if (chunk.done) {
            this.release();
            controller.close();
          } else {
            controller.enqueue(chunk.value);
          }
        },
        cancel: (reason) => {
          cancelled = true;
          this.abandon();
          return reader.cancel(reason);
        },
      },
      { highWaterMark: 0 }, // Read only what the client asks for.
    );
    return new Response(wrapped, response);
  }
}
