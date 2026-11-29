// [fork] W31: the gateway queues API (Queues page). Members read, owners and
// admins write.
import type { AppBindings } from "../app";
import { auditLog } from "../audit/audit-logger";
import { TenantService, type TenantSettings } from "../db/tenant";
import {
  vpcProvidersStatement,
  toVpcProviders,
} from "../live/provider-binding";
import { isAllowed, parseAllowlist, VPC_BINDING_RE } from "../llm/transport";
import { queueHistory } from "../metrics/queue-history";
import { knownKinds } from "../metrics/request-kinds";
import { requireAdmin } from "../middlewares/rbac";
import { configureQueue, readSchedulerState } from "../queue/scheduler-client";
import {
  configuredQueues,
  parseQueueInput,
  queueDefaults,
  queueKey,
  type ConfiguredQueue,
} from "../queue/settings";
import { safeJsonParse } from "../utils/crypto";
import { Hono } from "hono";

export const queuesRouter = new Hono<AppBindings>();

const MAX_RANGE_S = 400 * 86400;

function unixSeconds(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function isKnownKind(kind: string): boolean {
  return knownKinds().some((k) => k.kind === kind);
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// GET /api/queues — saved queues, known kinds with defaults, and the bindings
// this organization may use with their providers. One D1 batch.
queuesRouter.get("/", async (c) => {
  const orgId = c.get("session")!.organizationId!;
  const [rows, providerRows] = await c.env.DB.batch([
    // substr, not LIKE: `_` in a pattern would be a wildcard.
    c.env.DB.prepare(
      "SELECT key, value FROM tenant_settings WHERE organization_id = ? AND substr(key, 1, 6) = 'queue:'",
    ).bind(orgId),
    vpcProvidersStatement(c.env, orgId),
  ]);
  const saved: TenantSettings = {};
  for (const row of rows.results as Array<{ key: string; value: string }>) {
    saved[row.key] = safeJsonParse(row.value, null);
  }
  const allowlist = parseAllowlist(c.env.VPC_BINDINGS);
  const providers = new Map<string, string[]>();
  for (const name of allowlist.keys()) {
    if (name !== "" && isAllowed(allowlist, name, orgId)) {
      providers.set(name, []);
    }
  }
  for (const p of toVpcProviders(c.env, providerRows.results)) {
    providers.get(p.binding)?.push(p.provider);
  }
  return c.json({
    queues: configuredQueues(saved)
      .sort((a, b) => byName(a.binding, b.binding) || byName(a.kind, b.kind))
      .map((q) => ({ ...q, allowed: providers.has(q.binding) })),
    bindings: [...providers]
      .map(([binding, names]) => ({ binding, providers: names.sort(byName) }))
      .sort((a, b) => byName(a.binding, b.binding)),
    kinds: knownKinds().map((k) => ({ ...k, defaults: queueDefaults(k.kind) })),
  });
});

// GET /api/queues/live — the scheduler's state; null when it cannot be read.
// Registered before the routes with parameters.
queuesRouter.get("/live", async (c) => {
  const state = await readSchedulerState(
    c.env,
    c.get("session")!.organizationId!,
  );
  return c.json({ state });
});

// GET /api/queues/:binding/:kind/history?from=&to= — also for a removed queue.
queuesRouter.get("/:binding/:kind/history", async (c) => {
  const orgId = c.get("session")!.organizationId!;
  const from = unixSeconds(c.req.query("from"));
  const to = unixSeconds(c.req.query("to"));
  if (from === null || to === null) {
    return c.json({ error: "from and to must be unix seconds" }, 400);
  }
  if (from >= to) return c.json({ error: "from must be before to" }, 400);
  if (to - from > MAX_RANGE_S) {
    return c.json({ error: "range must be at most 400 days" }, 400);
  }
  return c.json(
    await queueHistory(
      c.env,
      orgId,
      c.req.param("binding"),
      c.req.param("kind"),
      from,
      to,
    ),
  );
});

// PUT /api/queues/:binding/:kind — adds a queue or replaces all its settings.
queuesRouter.put("/:binding/:kind", requireAdmin(), async (c) => {
  const session = c.get("session")!;
  const orgId = session.organizationId!;
  const binding = c.req.param("binding");
  const kind = c.req.param("kind");
  if (!isKnownKind(kind)) return c.json({ error: "Unknown kind" }, 400);
  if (!VPC_BINDING_RE.test(binding)) {
    return c.json({ error: "Invalid binding name" }, 400);
  }
  if (!isAllowed(parseAllowlist(c.env.VPC_BINDINGS), binding, orgId)) {
    return c.json(
      { error: "Binding is not allowed for this organization" },
      400,
    );
  }
  const body = await c.req.json().catch(() => undefined);
  const input = parseQueueInput(body);
  if ("error" in input) return c.json({ error: input.error }, 400);

  const revision = Date.now();
  await new TenantService(c.env.DB).putSetting(orgId, queueKey(binding, kind), {
    revision,
    ...input,
  });
  const queue: ConfiguredQueue = {
    binding,
    kind,
    revision,
    input,
    settings: { ...queueDefaults(kind), ...input },
  };
  // Best effort: the queue's next new call brings the settings anyway.
  await configureQueue(c.env, orgId, queue);
  await auditLog(c.env, {
    organizationId: orgId,
    userId: session.userId,
    action: "update",
    resourceType: "queue",
    resourceId: `${binding}:${kind}`,
    details: { binding, kind, settings: queue.settings },
  });
  return c.json({ queue });
});

// DELETE /api/queues/:binding/:kind — removes the queue; its history stays.
// Calls already waiting finish under their last settings.
queuesRouter.delete("/:binding/:kind", requireAdmin(), async (c) => {
  const session = c.get("session")!;
  const orgId = session.organizationId!;
  const binding = c.req.param("binding");
  const kind = c.req.param("kind");
  const notFound = () => c.json({ error: "Queue not found" }, 404);
  // Not the kind registry: a row of a retired kind must stay removable.
  if (!VPC_BINDING_RE.test(binding) || kind.includes(":")) return notFound();
  const removed = await new TenantService(c.env.DB).deleteSetting(
    orgId,
    queueKey(binding, kind),
  );
  if (!removed) return notFound();
  await auditLog(c.env, {
    organizationId: orgId,
    userId: session.userId,
    action: "delete",
    resourceType: "queue",
    resourceId: `${binding}:${kind}`,
    details: { binding, kind },
  });
  return c.json({ ok: true });
});
