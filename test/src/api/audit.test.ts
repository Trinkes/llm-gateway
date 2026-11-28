// [fork] W24: the audit log API.
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AUDIT_MAX_LIMIT, auditRouter } from "~/src/api/audit";
import type { AppBindings } from "~/src/app";
import { requireOrgMember } from "~/src/middlewares/rbac";
import type { SessionAuth } from "~/src/types";

function sessionFor(role: string, organizationId = "org_a"): SessionAuth {
  return {
    userId: "user_admin",
    sessionId: "sess_admin",
    organizationId,
    role,
    email: "admin@acme.test",
    expiresAt: 9999999999,
  };
}

/** The same guard chain as app.ts, minus the cookie session lookup. */
function buildApp(session: SessionAuth | null): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use("*", (c, next) => {
    if (session) c.set("session", session);
    return next();
  });
  app.use("/api/audit", requireOrgMember);
  app.use("/api/audit/*", requireOrgMember);
  app.route("/api/audit", auditRouter);
  return app;
}

type Entry = {
  id: string;
  timestamp: number;
  action: string;
  resource_type: string;
  resource_id: string | null;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  details: unknown;
};

type Page = {
  entries: Entry[];
  total: number;
  limit: number;
  offset: number;
};

async function get(
  path: string,
  session: SessionAuth | null = sessionFor("admin"),
) {
  const res = await buildApp(session).request(path, {}, env as never);
  return {
    status: res.status,
    body: (await res.json()) as Page & { error?: string },
  };
}

async function insert(
  id: string,
  org: string | null,
  userId: string,
  action: string,
  resourceType: string,
  timestamp: number,
  details: string | null = null,
) {
  await env.DB.prepare(
    "INSERT INTO audit_logs (id, organization_id, user_id, action, resource_type, resource_id, details, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      org,
      userId,
      action,
      resourceType,
      `res_${id}`,
      details,
      timestamp,
    )
    .run();
}

beforeAll(async () => {
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, emailVerified INTEGER NOT NULL, image TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);",
  );
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS audit_logs (id TEXT PRIMARY KEY, organization_id TEXT, user_id TEXT NOT NULL, action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT, details TEXT, timestamp INTEGER NOT NULL);",
  );
});

beforeEach(async () => {
  await env.DB.exec("DELETE FROM audit_logs");
  await env.DB.exec("DELETE FROM users");
  await env.DB.exec(
    "INSERT INTO users (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('user_admin', 'Ada Admin', 'admin@acme.test', 1, 0, 0), ('user_bob', 'Bob', 'bob@acme.test', 1, 0, 0)",
  );
  await insert(
    "a1",
    "org_a",
    "user_admin",
    "create",
    "api_key",
    100,
    '{"name":"ci"}',
  );
  await insert("a2", "org_a", "user_bob", "update", "provider", 200);
  await insert(
    "a3",
    "org_a",
    "user_admin",
    "delete",
    "api_key",
    300,
    "not json",
  );
  await insert("a4", "org_a", "user_gone", "create", "member", 400);
  await insert("b1", "org_b", "user_admin", "create", "api_key", 250);
  await insert("s1", null, "user_admin", "auth", "session", 260);
});

describe("GET /api/audit roles", () => {
  it("rejects a request without a session", async () => {
    expect((await get("/api/audit", null)).status).toBe(401);
  });

  it.each(["member", "viewer"])("rejects the %s role", async (role) => {
    expect((await get("/api/audit", sessionFor(role))).status).toBe(403);
    expect((await get("/api/audit/facets", sessionFor(role))).status).toBe(403);
  });

  it.each(["owner", "admin"])("allows the %s role", async (role) => {
    expect((await get("/api/audit", sessionFor(role))).status).toBe(200);
    expect((await get("/api/audit/facets", sessionFor(role))).status).toBe(200);
  });
});

describe("GET /api/audit", () => {
  it("returns only the tenant's entries, newest first, with actor names", async () => {
    const { status, body } = await get("/api/audit");
    expect(status).toBe(200);
    expect(body.total).toBe(4);
    expect(body.entries.map((e) => e.id)).toEqual(["a4", "a3", "a2", "a1"]);
    expect(body.entries[3]).toEqual({
      id: "a1",
      timestamp: 100,
      action: "create",
      resource_type: "api_key",
      resource_id: "res_a1",
      user_id: "user_admin",
      user_name: "Ada Admin",
      user_email: "admin@acme.test",
      details: { name: "ci" },
    });
    // Unknown actor (deleted user) and non-JSON details.
    expect(body.entries[0]).toMatchObject({ user_name: null, details: null });
    expect(body.entries[1].details).toBe("not json");
  });

  it("isolates tenants", async () => {
    const { body } = await get("/api/audit", sessionFor("owner", "org_b"));
    expect(body.entries.map((e) => e.id)).toEqual(["b1"]);
    expect(body.total).toBe(1);
  });

  it("filters by action, resource type and actor", async () => {
    expect(
      (await get("/api/audit?action=create")).body.entries.map((e) => e.id),
    ).toEqual(["a4", "a1"]);
    expect(
      (await get("/api/audit?resourceType=api_key")).body.entries.map(
        (e) => e.id,
      ),
    ).toEqual(["a3", "a1"]);
    expect(
      (await get("/api/audit?userId=user_bob")).body.entries.map((e) => e.id),
    ).toEqual(["a2"]);
    const both = await get("/api/audit?action=create&resourceType=api_key");
    expect(both.body.entries.map((e) => e.id)).toEqual(["a1"]);
    expect(both.body.total).toBe(1);
  });

  it("filters by date range, start inclusive and end exclusive", async () => {
    const { body } = await get("/api/audit?start=200&end=400");
    expect(body.entries.map((e) => e.id)).toEqual(["a3", "a2"]);
    expect(body.total).toBe(2);
    expect(
      (await get("/api/audit?start=300")).body.entries.map((e) => e.id),
    ).toEqual(["a4", "a3"]);
  });

  it("pages with a stable total", async () => {
    const first = await get("/api/audit?limit=2");
    expect(first.body).toMatchObject({ total: 4, limit: 2, offset: 0 });
    expect(first.body.entries.map((e) => e.id)).toEqual(["a4", "a3"]);
    const second = await get("/api/audit?limit=2&offset=2");
    expect(second.body).toMatchObject({ total: 4, limit: 2, offset: 2 });
    expect(second.body.entries.map((e) => e.id)).toEqual(["a2", "a1"]);
    const past = await get("/api/audit?limit=2&offset=10");
    expect(past.body).toMatchObject({ total: 4, entries: [] });
  });

  it("caps and floors the limit", async () => {
    expect((await get("/api/audit?limit=5000")).body.limit).toBe(
      AUDIT_MAX_LIMIT,
    );
    expect((await get("/api/audit?limit=0")).body.limit).toBe(1);
  });

  it.each([
    "/api/audit?start=abc",
    "/api/audit?end=-1",
    "/api/audit?start=400&end=400",
    "/api/audit?limit=1.5",
    "/api/audit?offset=-2",
    `/api/audit?action=${"x".repeat(129)}`,
    "/api/audit/facets?start=9&end=3",
  ])("rejects %s", async (path) => {
    expect((await get(path)).status).toBe(400);
  });
});

describe("GET /api/audit/facets", () => {
  it("lists the tenant's actions, resource types and actors", async () => {
    const res = await buildApp(sessionFor("admin")).request(
      "/api/audit/facets?start=100&end=400",
      {},
      env as never,
    );
    const { facets } = (await res.json()) as {
      facets: {
        action: string;
        resource_type: string;
        user_id: string;
        user_name: string | null;
        entries: number;
      }[];
    };
    expect(
      facets
        .map(
          (f) =>
            `${f.action}/${f.resource_type}/${f.user_id}/${f.user_name}/${f.entries}`,
        )
        .sort(),
    ).toEqual([
      "create/api_key/user_admin/Ada Admin/1",
      "delete/api_key/user_admin/Ada Admin/1",
      "update/provider/user_bob/Bob/1",
    ]);
  });
});
