// [fork] W31: the queues API, through the real app and the real schema.
import { applyRealSchema } from "../db/real-schema";
import { env } from "cloudflare:test";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createApp } from "~/src/app";
import { queueKey } from "~/src/queue/settings";
import type { SchedulerState } from "~/src/queue/types";
import type { SessionAuth } from "~/src/types";
import { sha256Hex } from "~/src/utils/crypto";

const ORG = "org_q";
const OTHER = "org_q_other";
const ALLOWLIST = `BOX:${ORG},EMPTY:${ORG}|org_z,ALL:*,THEIRS:${OTHER}`;
const FROM = 1_700_000_000;

const ROLES = ["owner", "admin", "member", "viewer"] as const;
type Role = (typeof ROLES)[number] | null;

async function signIn(role: Role, organizationId = ORG): Promise<string> {
  const token = `tok_${role}_${organizationId}`;
  const session: SessionAuth = {
    userId: "u",
    sessionId: `s_${role}`,
    organizationId,
    role: role ?? "member",
    email: "u@x.test",
    expiresAt: 9999999999,
  };
  await env.SESSION_CACHE.put(
    `session:${await sha256Hex(token)}`,
    JSON.stringify(session),
  );
  return token;
}

interface Scheduler {
  configure: ReturnType<typeof vi.fn>;
  state: ReturnType<typeof vi.fn>;
}

function scheduler(overrides: Partial<Scheduler> = {}): Scheduler {
  return {
    configure: vi.fn(async () => undefined),
    state: vi.fn(async (): Promise<SchedulerState> => ({
      queues: [],
      entries: [],
    })),
    ...overrides,
  };
}

interface Counts {
  prepares: number;
  batches: number;
}

function envWith(sched: Scheduler | null, counts?: Counts): Env {
  const db = counts
    ? {
        prepare: (sql: string) => {
          counts.prepares += 1;
          return env.DB.prepare(sql);
        },
        batch: (s: D1PreparedStatement[]) => {
          counts.batches += 1;
          return env.DB.batch(s);
        },
      }
    : env.DB;
  return {
    ...env,
    DB: db,
    VPC_BINDINGS: ALLOWLIST,
    REQUEST_SCHEDULER: sched
      ? { idFromName: (n: string) => n, get: () => sched }
      : undefined,
  } as unknown as Env;
}

async function call(
  method: string,
  path: string,
  opts: {
    role?: Role | "none";
    body?: unknown;
    sched?: Scheduler | null;
    counts?: Counts;
    org?: string;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.role !== "none") {
    headers.Authorization = `Bearer ${await signIn(opts.role ?? "admin", opts.org)}`;
  }
  const init: RequestInit = { method, headers };
  if (opts.body !== undefined) {
    init.body =
      typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json";
  }
  const res = await createApp().request(
    path,
    init,
    envWith(opts.sched === undefined ? scheduler() : opts.sched, opts.counts),
  );
  return { status: res.status, body: (await res.json()) as any };
}

const settingKeys = async (org = ORG) =>
  (
    await env.DB.prepare(
      "SELECT key FROM tenant_settings WHERE organization_id = ? ORDER BY key",
    )
      .bind(org)
      .all<{ key: string }>()
  ).results.map((r) => r.key);

const audits = async () =>
  (
    await env.DB.prepare(
      "SELECT action, resource_type, resource_id, user_id FROM audit_logs ORDER BY timestamp, id",
    ).all()
  ).results;

async function saveRow(org: string, key: string, value: unknown) {
  await env.DB.prepare(
    "INSERT OR REPLACE INTO tenant_settings (organization_id, key, value) VALUES (?, ?, ?)",
  )
    .bind(org, key, JSON.stringify(value))
    .run();
}

beforeAll(async () => {
  await applyRealSchema(env.DB);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u', 'U', 'u@x.test', 1, 0, 0)",
    ),
    ...[ORG, OTHER].map((id) =>
      env.DB.prepare(
        "INSERT INTO organizations (id, name, slug, createdAt) VALUES (?, ?, ?, 0)",
      ).bind(id, id, id),
    ),
  ]);
});

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM tenant_settings"),
    env.DB.prepare("DELETE FROM audit_logs"),
    env.DB.prepare("DELETE FROM provider_configs"),
    env.DB.prepare("DELETE FROM request_metrics"),
  ]);
});

afterEach(() => vi.restoreAllMocks());

describe("access", () => {
  const routes: Array<[string, string]> = [
    ["GET", "/api/queues"],
    ["GET", "/api/queues/live"],
    ["GET", `/api/queues/BOX/chat/history?from=${FROM}&to=${FROM + 60}`],
  ];

  it.each(routes)("%s %s: signed out is 401", async (method, path) => {
    expect((await call(method, path, { role: "none" })).status).toBe(401);
  });

  it.each(routes)("%s %s: a viewer gets 403", async (method, path) => {
    expect((await call(method, path, { role: "viewer" })).status).toBe(403);
  });

  it.each(routes)("%s %s: a member can read", async (method, path) => {
    expect((await call(method, path, { role: "member" })).status).toBe(200);
  });

  it.each(["PUT", "DELETE"])("%s: signed out is 401", async (method) => {
    const res = await call(method, "/api/queues/BOX/chat", {
      role: "none",
      body: { limit: 1 },
    });
    expect(res.status).toBe(401);
  });

  it.each(["viewer", "member"] as const)("a %s cannot write", async (role) => {
    for (const method of ["PUT", "DELETE"]) {
      const res = await call(method, "/api/queues/BOX/chat", {
        role,
        body: { limit: 1 },
      });
      expect(res.status).toBe(403);
    }
    expect(await settingKeys()).toEqual([]);
  });

  it.each(["owner", "admin"] as const)("an %s can write", async (role) => {
    const put = await call("PUT", "/api/queues/BOX/chat", {
      role,
      body: { limit: 2 },
    });
    expect(put.status).toBe(200);
    const del = await call("DELETE", "/api/queues/BOX/chat", { role });
    expect(del.status).toBe(200);
  });
});

describe("GET /api/queues", () => {
  it("lists queues, bindings, providers and kinds in one batch", async () => {
    await env.DB.batch(
      [
        [ORG, "zeta", "BOX"],
        [ORG, "alpha", "BOX"],
        [ORG, "solo", "ALL"],
        [OTHER, "theirs", "THEIRS"],
        [ORG, "nobinding", "NOPE"],
      ].map(([org, provider, binding]) =>
        env.DB.prepare(
          "INSERT INTO provider_configs (id, organization_id, provider, config) VALUES (?, ?, ?, ?)",
        ).bind(
          `${org}-${provider}`,
          org,
          provider,
          JSON.stringify({
            keys: [],
            settings: { transport: "vpc", vpcBinding: binding },
          }),
        ),
      ),
    );
    await saveRow(ORG, queueKey("BOX", "chat"), { revision: 5, limit: 2 });
    const counts: Counts = { prepares: 0, batches: 0 };
    const { status, body } = await call("GET", "/api/queues", { counts });
    expect(status).toBe(200);
    expect(counts.batches).toBe(1);
    expect(body.bindings).toEqual([
      { binding: "ALL", providers: ["solo"] },
      { binding: "BOX", providers: ["alpha", "zeta"] },
      { binding: "EMPTY", providers: [] },
    ]);
    expect(body.queues).toEqual([
      {
        binding: "BOX",
        kind: "chat",
        revision: 5,
        input: { limit: 2 },
        settings: {
          limit: 2,
          maxWaiting: 100,
          keepaliveWaitS: 600,
          plainWaitS: 90,
          levelUpS: 120,
          holdS: 0,
        },
        allowed: true,
      },
    ]);
    const image = body.kinds.find((k: any) => k.kind === "image");
    expect(image).toMatchObject({
      label: "Image",
      unit: "images",
      defaults: { holdS: 180, maxWaiting: 100 },
    });
    expect(image.defaults).not.toHaveProperty("limit");
  });

  it("marks a queue whose binding is no longer allowed", async () => {
    await saveRow(ORG, queueKey("OLD", "chat"), { revision: 1, limit: 1 });
    await saveRow(ORG, queueKey("BOX", "chat"), { revision: 1, limit: 1 });
    const { body } = await call("GET", "/api/queues");
    expect(body.queues.map((q: any) => [q.binding, q.allowed])).toEqual([
      ["BOX", true],
      ["OLD", false],
    ]);
  });

  it("lists only this organization's providers on a shared binding", async () => {
    await env.DB.batch(
      [
        [ORG, "mine", "ALL"],
        [OTHER, "leaky-other-org", "ALL"],
        [OTHER, "leaky-empty", "EMPTY"],
      ].map(([org, provider, binding]) =>
        env.DB.prepare(
          "INSERT INTO provider_configs (id, organization_id, provider, config) VALUES (?, ?, ?, ?)",
        ).bind(
          `${org}-${provider}`,
          org,
          provider,
          JSON.stringify({
            keys: [],
            settings: { transport: "vpc", vpcBinding: binding },
          }),
        ),
      ),
    );
    const { body } = await call("GET", "/api/queues");
    expect(body.bindings).toEqual([
      { binding: "ALL", providers: ["mine"] },
      { binding: "BOX", providers: [] },
      { binding: "EMPTY", providers: [] },
    ]);
  });

  it("never returns another organization's data", async () => {
    await saveRow(OTHER, queueKey("THEIRS", "chat"), { revision: 1, limit: 1 });
    await saveRow(ORG, "queuexyz", { revision: 1, limit: 1 });
    await saveRow(ORG, "spend", { x: 1 });
    const { body } = await call("GET", "/api/queues");
    expect(body.queues).toEqual([]);
    expect(body.bindings.map((b: any) => b.binding)).not.toContain("THEIRS");
  });

  it("ignores an invalid row and still lists the others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await saveRow(ORG, queueKey("BOX", "chat"), { revision: 1, limit: 999 });
    await saveRow(ORG, queueKey("BOX", "image"), { revision: 1, limit: 3 });
    await env.DB.prepare(
      "INSERT INTO tenant_settings (organization_id, key, value) VALUES (?, ?, 'not json')",
    )
      .bind(ORG, queueKey("BOX", "speech"))
      .run();
    const { body } = await call("GET", "/api/queues");
    expect(body.queues.map((q: any) => q.kind)).toEqual(["image"]);
  });
});

describe("PUT /api/queues/:binding/:kind", () => {
  const body = { limit: 3, maxWaiting: 7 };

  it("saves one row, configures the scheduler, audits and returns the queue", async () => {
    const sched = scheduler();
    const before = Date.now();
    const res = await call("PUT", "/api/queues/BOX/chat", { body, sched });
    expect(res.status).toBe(200);
    const queue = res.body.queue;
    expect(queue).toMatchObject({
      binding: "BOX",
      kind: "chat",
      input: body,
      settings: { limit: 3, maxWaiting: 7, levelUpS: 120, holdS: 0 },
    });
    expect(queue.revision).toBeGreaterThanOrEqual(before);

    expect(await settingKeys()).toEqual(["queue:BOX:chat"]);
    const row = await env.DB.prepare(
      "SELECT value FROM tenant_settings WHERE key = 'queue:BOX:chat'",
    ).first<{ value: string }>();
    expect(JSON.parse(row!.value)).toEqual({
      revision: queue.revision,
      limit: 3,
      maxWaiting: 7,
    });
    expect(sched.configure).toHaveBeenCalledTimes(1);
    expect(sched.configure).toHaveBeenCalledWith(queue);
    expect(await audits()).toEqual([
      {
        action: "update",
        resource_type: "queue",
        resource_id: "BOX:chat",
        user_id: "u",
      },
    ]);
  });

  it("configures the scheduler after the save and before the audit", async () => {
    let atConfigure: unknown;
    const sched = scheduler({
      configure: vi.fn(async () => {
        atConfigure = { saved: await settingKeys(), audits: await audits() };
      }),
    });
    await call("PUT", "/api/queues/BOX/chat", { body, sched });
    expect(atConfigure).toEqual({ saved: ["queue:BOX:chat"], audits: [] });
    expect(await audits()).toHaveLength(1);
  });

  it("returns an omitted optional field to its default", async () => {
    await call("PUT", "/api/queues/BOX/image", {
      body: { limit: 2, holdS: 5 },
    });
    const { body: again } = await call("PUT", "/api/queues/BOX/image", {
      body: { limit: 2 },
    });
    expect(again.queue.input).toEqual({ limit: 2 });
    expect(again.queue.settings.holdS).toBe(180);
    const list = (await call("GET", "/api/queues")).body;
    expect(list.queues[0].input).toEqual({ limit: 2 });
  });

  it("still succeeds when the scheduler fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sched = scheduler({
      configure: vi.fn(async () => {
        throw new Error("down");
      }),
    });
    const res = await call("PUT", "/api/queues/BOX/chat", { body, sched });
    expect(res.status).toBe(200);
    expect(await settingKeys()).toEqual(["queue:BOX:chat"]);
    expect(await audits()).toHaveLength(1);
  });

  it.each([
    ["an unknown kind", "/api/queues/BOX/video", body],
    ["a badly formed binding", "/api/queues/box/chat", body],
    ["a binding that is not allowed", "/api/queues/THEIRS/chat", body],
    ["an unlisted binding", "/api/queues/NOPE/chat", body],
    ["a missing limit", "/api/queues/BOX/chat", {}],
    ["a limit out of range", "/api/queues/BOX/chat", { limit: 65 }],
    ["an unknown field", "/api/queues/BOX/chat", { limit: 1, extra: 1 }],
    ["a body that is not an object", "/api/queues/BOX/chat", [1]],
    ["a malformed percent escape", "/api/queues/%ZZ/chat", body],
    ["an encoded colon", "/api/queues/BOX%3Aimage/chat", body],
  ])("rejects %s and saves nothing", async (_name, path, payload) => {
    const sched = scheduler();
    const res = await call("PUT", path, { body: payload, sched });
    expect(res.status).toBe(400);
    expect(await settingKeys()).toEqual([]);
    expect(sched.configure).not.toHaveBeenCalled();
    expect(await audits()).toEqual([]);
  });

  it("rejects a body that is not JSON", async () => {
    const res = await call("PUT", "/api/queues/BOX/chat", { body: "{nope" });
    expect(res.status).toBe(400);
    expect(await settingKeys()).toEqual([]);
  });

  it("allows a binding that is allowed for every organization", async () => {
    const res = await call("PUT", "/api/queues/ALL/chat", { body });
    expect(res.status).toBe(200);
  });

  it("writes only the queue's own row", async () => {
    await saveRow(ORG, "spend", { x: 1 });
    await call("PUT", "/api/queues/BOX/chat", { body });
    expect(await settingKeys()).toEqual(["queue:BOX:chat", "spend"]);
  });
});

describe("DELETE /api/queues/:binding/:kind", () => {
  it("removes the row and audits, without calling the scheduler", async () => {
    const sched = scheduler();
    await saveRow(ORG, queueKey("BOX", "chat"), { revision: 1, limit: 1 });
    await saveRow(ORG, queueKey("BOX", "image"), { revision: 1, limit: 1 });
    const res = await call("DELETE", "/api/queues/BOX/chat", { sched });
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(await settingKeys()).toEqual(["queue:BOX:image"]);
    expect(sched.configure).not.toHaveBeenCalled();
    expect(await audits()).toEqual([
      {
        action: "delete",
        resource_type: "queue",
        resource_id: "BOX:chat",
        user_id: "u",
      },
    ]);
  });

  it("works for a binding that is no longer allowed and keeps the history", async () => {
    await saveRow(ORG, queueKey("OLD", "chat"), { revision: 1, limit: 1 });
    await env.DB.prepare(
      `INSERT INTO request_metrics (id, organization_id, timestamp, provider, model, method,
         status_code, latency_ms, queue_binding, queue_wait_ms, queue_priority, queue_outcome)
       VALUES ('r', ?, ?, 'p', 'm', 'chat', 200, 1, 'OLD', 5, 'normal', 'granted')`,
    )
      .bind(ORG, FROM)
      .run();
    expect((await call("DELETE", "/api/queues/OLD/chat")).status).toBe(200);
    expect(await settingKeys()).toEqual([]);
    const history = await call(
      "GET",
      `/api/queues/OLD/chat/history?from=${FROM}&to=${FROM + 60}`,
    );
    expect(history.body.totals.calls).toBe(1);
  });

  it("removes a saved queue whose kind is no longer registered", async () => {
    await saveRow(ORG, "queue:OLD:retired", { revision: 1, limit: 1 });
    const res = await call("DELETE", "/api/queues/OLD/retired");
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(await settingKeys()).toEqual([]);
    expect(await audits()).toEqual([
      {
        action: "delete",
        resource_type: "queue",
        resource_id: "OLD:retired",
        user_id: "u",
      },
    ]);
  });

  it.each([
    "/api/queues/BOX/chat",
    "/api/queues/BOX/video",
    "/api/queues/box/chat",
    "/api/queues/%ZZ/chat",
  ])("gives 404 and no audit entry for %s", async (path) => {
    await saveRow(OTHER, queueKey("BOX", "chat"), { revision: 1, limit: 1 });
    const res = await call("DELETE", path);
    expect(res.status).toBe(404);
    expect(await audits()).toEqual([]);
    expect(await settingKeys(OTHER)).toEqual(["queue:BOX:chat"]);
  });
});

describe("GET /api/queues/live", () => {
  const state: SchedulerState = {
    queues: [
      {
        binding: "BOX",
        kind: "chat",
        limit: 1,
        running: 1,
        waiting: 0,
        held: 0,
      },
    ],
    entries: [],
  };

  it("returns the scheduler state without a D1 call", async () => {
    const counts: Counts = { prepares: 0, batches: 0 };
    const sched = scheduler({ state: vi.fn(async () => state) });
    const res = await call("GET", "/api/queues/live", { sched, counts });
    expect(res).toEqual({ status: 200, body: { state } });
    expect(counts).toEqual({ prepares: 0, batches: 0 });
  });

  it("returns null when the scheduler fails or is not bound", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = scheduler({
      state: vi.fn(async () => {
        throw new Error("down");
      }),
    });
    expect(
      (await call("GET", "/api/queues/live", { sched: failing })).body,
    ).toEqual({ state: null });
    expect(
      (await call("GET", "/api/queues/live", { sched: null })).body,
    ).toEqual({ state: null });
  });

  it("is not read as a binding", async () => {
    const sched = scheduler();
    await call("GET", "/api/queues/live", { sched });
    expect(sched.state).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/queues/:binding/:kind/history", () => {
  const url = (query: string, path = "BOX/chat") =>
    `/api/queues/${path}/history${query}`;

  it("returns the history, empty for an unknown binding or kind", async () => {
    for (const path of ["BOX/chat", "NOPE/chat", "BOX/video", "%ZZ/chat"]) {
      const res = await call(
        "GET",
        url(`?from=${FROM}&to=${FROM + 3600}`, path),
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        start: FROM,
        end: FROM + 3600,
        bucketSeconds: 3600,
        totals: { calls: 0, waitAvgMs: null },
        series: [],
        recent: [],
      });
    }
  });

  it("only reads the session's organization", async () => {
    await env.DB.prepare(
      `INSERT INTO request_metrics (id, organization_id, timestamp, provider, model, method,
         status_code, latency_ms, queue_binding, queue_wait_ms, queue_priority, queue_outcome)
       VALUES ('r', ?, ?, 'p', 'm', 'chat', 200, 1, 'BOX', 5, 'normal', 'granted')`,
    )
      .bind(OTHER, FROM)
      .run();
    const res = await call("GET", url(`?from=${FROM}&to=${FROM + 60}`));
    expect(res.body.totals.calls).toBe(0);
  });

  it.each([
    ["missing from", `?to=${FROM}`],
    ["missing to", `?from=${FROM}`],
    ["a fraction", `?from=1.5&to=${FROM}`],
    ["not a number", `?from=abc&to=${FROM}`],
    ["a negative number", `?from=-5&to=${FROM}`],
    ["an unsafe integer", `?from=1&to=99999999999999999999`],
    ["from after to", `?from=${FROM + 1}&to=${FROM}`],
    ["from equal to", `?from=${FROM}&to=${FROM}`],
    ["over 400 days", `?from=0&to=${400 * 86400 + 1}`],
  ])("rejects %s", async (_name, query) => {
    expect((await call("GET", url(query))).status).toBe(400);
  });

  it("accepts exactly 400 days", async () => {
    const res = await call("GET", url(`?from=0&to=${400 * 86400}`));
    expect(res.status).toBe(200);
    expect(res.body.bucketSeconds).toBe(86400);
  });
});
