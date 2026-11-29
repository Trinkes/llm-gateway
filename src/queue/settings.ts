import type { TenantSettings } from "../db/tenant";
import { VPC_BINDING_RE } from "../llm/transport";
import { knownKinds } from "../metrics/request-kinds";

// [fork] W31: one queue is an organization + vpc binding + request kind. Its
// settings are one tenant_settings row, `queue:<binding>:<kind>`, holding
// `{ revision, limit, ...optional fields }`; `revision` is the save time in ms.
export interface QueueSettings {
  limit: number;
  maxWaiting: number;
  keepaliveWaitS: number;
  plainWaitS: number;
  levelUpS: number;
  holdS: number;
}

export type QueueInput = Pick<QueueSettings, "limit"> & Partial<QueueSettings>;

export interface ConfiguredQueue {
  binding: string;
  kind: string;
  revision: number;
  /** As saved. */
  input: QueueInput;
  /** With defaults filled in. */
  settings: QueueSettings;
}

const PREFIX = "queue:";

// Whole-number ranges, in the order the fields are checked.
const RANGES: Record<keyof QueueSettings, [number, number]> = {
  limit: [1, 64],
  maxWaiting: [1, 500],
  keepaliveWaitS: [10, 900],
  plainWaitS: [5, 90],
  levelUpS: [10, 900],
  holdS: [0, 900],
};
const FIELDS = Object.keys(RANGES) as (keyof QueueSettings)[];

// Image jobs take minutes, so a slot is held longer to let a burst finish.
const IMAGE_HOLD_S = 180;

export function queueKey(binding: string, kind: string): string {
  return `${PREFIX}${binding}:${kind}`;
}

export function queueDefaults(kind: string): Omit<QueueSettings, "limit"> {
  return {
    maxWaiting: 100,
    keepaliveWaitS: 600,
    plainWaitS: 90,
    levelUpS: 120,
    holdS: kind === "image" ? IMAGE_HOLD_S : 0,
  };
}

export function parseQueueInput(body: unknown): QueueInput | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "Body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!Object.hasOwn(RANGES, key)) return { error: `Unknown field ${key}` };
  }
  const input: Partial<QueueSettings> = {};
  for (const field of FIELDS) {
    const value = record[field];
    const [min, max] = RANGES[field];
    if (value === undefined && field !== "limit") continue;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    ) {
      return { error: `${field} must be a whole number from ${min} to ${max}` };
    }
    input[field] = value;
  }
  return input as QueueInput;
}

function parseKey(key: string): { binding: string; kind: string } | null {
  if (!key.startsWith(PREFIX)) return null;
  const [binding, kind, ...rest] = key.slice(PREFIX.length).split(":");
  if (!binding || !kind || rest.length > 0) return null;
  if (!VPC_BINDING_RE.test(binding)) return null;
  if (!knownKinds().some((k) => k.kind === kind)) return null;
  return { binding, kind };
}

function parseRow(key: string, value: unknown): ConfiguredQueue | null {
  const parts = parseKey(key);
  if (!parts) return null;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const { revision, ...fields } = value as Record<string, unknown>;
  if (typeof revision !== "number" || !Number.isFinite(revision)) return null;
  const input = parseQueueInput(fields);
  if ("error" in input) return null;
  return {
    ...parts,
    revision,
    input,
    settings: { ...queueDefaults(parts.kind), ...input },
  };
}

/** Every valid queue row; a bad row is logged and skipped. */
export function configuredQueues(settings: TenantSettings): ConfiguredQueue[] {
  const queues: ConfiguredQueue[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(PREFIX)) continue;
    const queue = parseRow(key, value);
    if (queue) queues.push(queue);
    else console.error(`Ignoring invalid queue setting ${key}`);
  }
  return queues;
}

/** null unless the provider uses vpc and this backend and kind have a valid queue. */
export function queueForCall(
  settings: TenantSettings,
  providerSettings: Record<string, unknown>,
  kind: string,
): ConfiguredQueue | null {
  const binding = providerSettings.vpcBinding;
  if (providerSettings.transport !== "vpc" || typeof binding !== "string") {
    return null;
  }
  const key = queueKey(binding, kind);
  const queue = parseRow(key, settings[key]);
  if (!queue && settings[key] !== undefined) {
    console.error(`Ignoring invalid queue setting ${key}`);
  }
  return queue;
}
