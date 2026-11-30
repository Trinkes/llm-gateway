import { inFlightLabel } from "../live/in-flight";
import { trackInFlight, untrackInFlight } from "../live/in-flight-tracker";
import type { QueueResult } from "../queue/types";
import { newUuid } from "../utils/crypto";
import { pushMetric, MetricDraft } from "./collector";
import { computeCostUsd, getModelPricing, TokenUsage } from "./cost-tracker";
import type { StreamTimings } from "./stream-timer";

export interface ChatAttempt {
  organizationId: string;
  apiKeyId: string | null;
  startedAt: number;
  provider: string;
  model: string;
  method: string; // [fork] W15, W17: request kind, see request-kinds.ts
  /**
   * [fork] W24: the Live page's in-flight entry this attempt ends. W31: a
   * bypassed queue changes it, so read it when the row is recorded.
   */
  inFlightId?: string;
  /** [fork] W31: set after startAttempt; read when the row is recorded. */
  queue?: QueueResult;
}

/**
 * [fork] W24: start an attempt now and show it on the Live page as in
 * flight until its request row is recorded. `label` names what the call
 * does when its kind alone does not (image edits share the `image` kind);
 * `apiKeyName` is only shown there, request rows join the name by key id.
 */
export function startAttempt(
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  {
    apiKeyName,
    ...fields
  }: Omit<ChatAttempt, "startedAt" | "inFlightId"> & {
    apiKeyName: string | null;
  },
  label?: string,
): ChatAttempt {
  const id = newUuid();
  const attempt: ChatAttempt = {
    ...fields,
    startedAt: Date.now(),
    inFlightId: id,
  };
  trackInFlight(env, ctx, attempt.organizationId, {
    id,
    provider: attempt.provider,
    model: attempt.model,
    kind: attempt.method,
    label: inFlightLabel(attempt.method, label),
    keyName: apiKeyName,
    startedAt: attempt.startedAt,
  });
  return attempt;
}

/** [fork] W24: the attempt ends without a request row (a setup error). */
export function abandonAttempt(
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  attempt: ChatAttempt,
): void {
  if (attempt.inFlightId) {
    untrackInFlight(env, ctx, attempt.organizationId, attempt.inFlightId);
  }
}

const EMPTY_USAGE: TokenUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
};

/**
 * Records one LLM chat attempt. `usage` may carry token counts and/or a direct
 * cost; when cost is absent we estimate it against the pricing table. Fire
 * off without awaiting (caller uses ctx.waitUntil) to keep latency to <5ms.
 */
export async function recordChatRequest(
  env: Env,
  attempt: ChatAttempt,
  outcome: {
    statusCode: number;
    usage?: TokenUsage | null;
    costUsd?: number | null;
    errorMessage?: string | null;
    cacheHit?: number;
    /** Streamed replies only: time to first output and decode duration. */
    timings?: StreamTimings | null;
    /** [fork] W17: count of the kind's own unit when it is not tokens. */
    units?: number | null;
  },
): Promise<void> {
  const usage = outcome.usage ?? EMPTY_USAGE;
  const elapsedMs = Date.now() - attempt.startedAt;
  let costUsd = outcome.costUsd ?? null;
  if (costUsd === null && (usage.input > 0 || usage.output > 0)) {
    const pricing = await getModelPricing(env, attempt.provider, attempt.model);
    costUsd = computeCostUsd(pricing, usage);
  }

  const draft: MetricDraft = {
    organization_id: attempt.organizationId,
    api_key_id: attempt.apiKeyId,
    provider: attempt.provider,
    model: attempt.model,
    method: attempt.method,
    status_code: outcome.statusCode,
    latency_ms: Math.max(elapsedMs, 0),
    cache_hit: outcome.cacheHit ?? 0,
    tokens_input: usage.input > 0 ? usage.input : null,
    tokens_output: usage.output > 0 ? usage.output : null,
    tokens_cached:
      usage.cacheRead + usage.cacheWrite > 0
        ? usage.cacheRead + usage.cacheWrite
        : null,
    // Distinct prompt-cache accounting: read = hits, write = cache creation.
    tokens_cache_read: usage.cacheRead > 0 ? usage.cacheRead : null,
    tokens_cache_write: usage.cacheWrite > 0 ? usage.cacheWrite : null,
    cost_usd: costUsd,
    error_message: outcome.errorMessage ?? null,
    ttft_ms: outcome.timings?.ttftMs ?? null,
    decode_ms: outcome.timings?.decodeMs ?? null,
    units: outcome.units ?? null,
    queue_binding: attempt.queue?.binding ?? null,
    queue_wait_ms: attempt.queue?.waitMs ?? null,
    queue_priority: attempt.queue?.priority ?? null,
    queue_outcome: attempt.queue?.outcome ?? null,
    in_flight_id: attempt.inFlightId ?? null,
  };
  await pushMetric(env, draft);
}
