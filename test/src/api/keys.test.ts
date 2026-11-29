import { env } from "cloudflare:test";
import { Hono } from "hono";
import { describe, it, expect, beforeAll } from "vitest";
import { keysRouter } from "~/src/api/keys";
import type { AppBindings } from "~/src/app";
import type { SessionAuth } from "~/src/types";
import { nowSeconds } from "~/src/utils/crypto";

const session: SessionAuth = {
  userId: "user_1",
  sessionId: "sess_1",
  organizationId: "org_1",
  role: "admin",
  email: "admin@acme.test",
  expiresAt: 9999999999,
};

function buildApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.use("*", (c, next) => {
    c.set("session", session);
    return next();
  });
  app.route("/api/keys", keysRouter);
  return app;
}

beforeAll(async () => {
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, created_at INTEGER NOT NULL, is_root_tenant INTEGER NOT NULL DEFAULT 0, system_prefix TEXT, custom_prefix TEXT);",
  );
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, key_prefix TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, expires_at INTEGER, archived_at INTEGER, status TEXT NOT NULL DEFAULT 'active', scopes TEXT NOT NULL DEFAULT '{}', spend_disabled_until INTEGER);",
  );
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS audit_logs (id TEXT PRIMARY KEY, organization_id TEXT, user_id TEXT NOT NULL, action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT, details TEXT, timestamp INTEGER NOT NULL);",
  );
});

const RESPONSE = "response";

async function fetchJson(
  app: Hono<AppBindings>,
  path: string,
  init?: RequestInit,
) {
  const res = await app.request(path, init, env as never);
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, body, [RESPONSE]: res };
}

describe("GET /api/keys", () => {
  it("returns an empty list and never exposes key material", async () => {
    const app = buildApp();
    const { status, body } = await fetchJson(app, "/api/keys");
    expect(status).toBe(200);
    expect(body).toEqual({ keys: [] });
  });
});

describe("POST /api/keys", () => {
  it("creates a key and returns plaintext exactly once", async () => {
    const app = buildApp();
    const { status, body } = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "prod-key" }),
    });
    expect(status).toBe(201);
    expect(body.key).toMatch(/^sk_live_[0-9a-f]{64}$/);
    expect(body.keyPrefix).toBe(body.key.slice(0, 8));
    expect(body.status).toBe("active");

    const row = await env.DB.prepare(
      "SELECT key_hash, name, key_prefix FROM api_keys WHERE id = ?",
    )
      .bind(body.id)
      .first<{ key_hash: string; name: string; key_prefix: string }>();
    expect(row).not.toBeNull();
    expect(row!.name).toBe("prod-key");
    expect(row!.key_hash).not.toBe(body.key);
    expect(row!.key_prefix).toBe(body.key.slice(0, 8));
  });

  it("stores scopes and expiry", async () => {
    const app = buildApp();
    const { status, body } = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "scoped",
        expiresAt: 9999999999,
        scopes: {
          providers: ["openai", "google-ai-studio"],
          models: ["gpt-4o"],
          spendCapUsd: 25,
          defaultProvider: "google",
        },
      }),
    });
    expect(status).toBe(201);
    expect(body.scopes.providers).toEqual(["openai", "google-ai-studio"]);
    expect(body.scopes.defaultProvider).toBe("google-ai-studio");
    expect(body.expiresAt).toBe(9999999999);
  });

  // [fork] W16
  it("rejects a default provider outside the key's provider list", async () => {
    const app = buildApp();
    const { status, body } = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "scoped",
        scopes: { providers: ["openai"], defaultProvider: "anthropic" },
      }),
    });
    expect(status).toBe(400);
    expect(JSON.stringify(body)).toContain("defaultProvider must be one of");
  });

  // [fork] W31
  it("stores a key priority and rejects an unknown one", async () => {
    const app = buildApp();
    const ok = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "prio", scopes: { priority: "high" } }),
    });
    expect(ok.status).toBe(201);
    expect(ok.body.scopes.priority).toBe("high");
    const bad = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "prio2", scopes: { priority: "urgent" } }),
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("scopes.priority must be high, normal or low");
  });

  it("rejects an unknown scopes.defaultProvider", async () => {
    const app = buildApp();
    const { status } = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "scoped",
        scopes: { defaultProvider: "No-Such" },
      }),
    });
    expect(status).toBe(400);
  });

  it.each([
    [JSON.stringify({ name: 42 }), "non-string name"],
    [
      JSON.stringify({ scopes: { providers: "openai" } }),
      "bad providers scope",
    ],
    [JSON.stringify({ scopes: { spendCapUsd: -5 } }), "negative spendCapUsd"],
    [JSON.stringify({ expiresAt: "soon" }), "bad expiresAt"],
    ["not-json", "invalid JSON"],
  ])("rejects a request with %s", async (payload) => {
    const app = buildApp();
    const { status } = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
    expect(status).toBe(400);
  });
});

describe("GET /api/keys/:id", () => {
  it("lists keys with masked prefix only", async () => {
    const app = buildApp();
    await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "mask-me" }),
    });
    const { status, body } = await fetchJson(app, "/api/keys");
    expect(status).toBe(200);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("key_hash");
    expect(serialized).toMatch(/sk_live_/);
    expect(body.keys[0].keyPrefix).toBe(body.keys[0].keyPrefix.slice(0, 8));
  });
});

describe("PATCH /api/keys/:id", () => {
  it("updates name and status", async () => {
    const app = buildApp();
    const created = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "before" }),
    });
    const patched = await fetchJson(app, `/api/keys/${created.body.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "after", status: "revoked" }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.key.name).toBe("after");
    expect(patched.body.key.status).toBe("revoked");
  });

  // [fork] W31
  it("patches a key priority and rejects an unknown one", async () => {
    const app = buildApp();
    const created = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "p" }),
    });
    const patched = await fetchJson(app, `/api/keys/${created.body.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scopes: { priority: "high" } }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.key.scopes.priority).toBe("high");
    const bad = await fetchJson(app, `/api/keys/${created.body.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scopes: { priority: "urgent" } }),
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("scopes.priority must be high, normal or low");
  });

  it("rejects an invalid status", async () => {
    const app = buildApp();
    const created = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "x" }),
    });
    const res = await fetchJson(app, `/api/keys/${created.body.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "bogus" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 404 for an unknown key", async () => {
    const app = buildApp();
    const res = await fetchJson(app, "/api/keys/key_nope_000", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "x" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("POST /api/keys/:id/rotate", () => {
  it("rotates the secret under the same id", async () => {
    const app = buildApp();
    const created = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "rotater" }),
    });
    const oldSecret = created.body.key;

    const rotated = await fetchJson(
      app,
      `/api/keys/${created.body.id}/rotate`,
      {
        method: "POST",
      },
    );
    expect(rotated.status).toBe(200);
    expect(rotated.body.key).not.toBe(oldSecret);

    const row = await env.DB.prepare(
      "SELECT key_hash, key_prefix FROM api_keys WHERE id = ?",
    )
      .bind(created.body.id)
      .first<{ key_hash: string; key_prefix: string }>();
    expect(row!.key_hash).not.toBe(oldSecret);
    expect(row!.key_prefix).toBe(rotated.body.key.slice(0, 8));
  });

  it("returns 404 for an unknown key", async () => {
    const app = buildApp();
    const res = await fetchJson(app, "/api/keys/key_nope_000/rotate", {
      method: "POST",
    });
    expect(res.status).toBe(404);
  });
});

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function createKey(app: Hono<AppBindings>, body: unknown) {
  return fetchJson(app, "/api/keys", jsonInit("POST", body));
}

async function storedExpiry(id: string) {
  const row = await env.DB.prepare(
    "SELECT expires_at FROM api_keys WHERE id = ?",
  )
    .bind(id)
    .first<{ expires_at: number | null }>();
  return row!.expires_at;
}

describe("API key expiry validation", () => {
  it.each([
    [nowSeconds() - 60, "expiresAt must be in the future"],
    [nowSeconds() + 3600.5, "expiresAt must be a unix timestamp (seconds)"],
    ["2030-01-01", "expiresAt must be a unix timestamp (seconds)"],
    [
      (nowSeconds() + 3600) * 1000,
      "expiresAt looks like milliseconds; send unix seconds",
    ],
  ])("create rejects expiresAt=%s", async (expiresAt, error) => {
    const res = await createKey(buildApp(), { name: "bad", expiresAt });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it("create treats a null expiresAt as never", async () => {
    const res = await createKey(buildApp(), { name: "n", expiresAt: null });
    expect(res.status).toBe(201);
    expect(res.body.expiresAt).toBeNull();
  });

  it("patch sets, clears and validates the expiry", async () => {
    const app = buildApp();
    const created = await createKey(app, { name: "patchy" });
    const id = created.body.id;
    const future = nowSeconds() + 86400;

    let res = await fetchJson(
      app,
      `/api/keys/${id}`,
      jsonInit("PATCH", { expiresAt: future }),
    );
    expect(res.status).toBe(200);
    expect(res.body.key.expiresAt).toBe(future);

    res = await fetchJson(
      app,
      `/api/keys/${id}`,
      jsonInit("PATCH", { expiresAt: null }),
    );
    expect(res.status).toBe(200);
    expect(res.body.key.expiresAt).toBeNull();

    res = await fetchJson(
      app,
      `/api/keys/${id}`,
      jsonInit("PATCH", { expiresAt: nowSeconds() - 1 }),
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("expiresAt must be in the future");

    res = await fetchJson(
      app,
      `/api/keys/${id}`,
      jsonInit("PATCH", { expiresAt: "soon" }),
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(
      "expiresAt must be a unix timestamp (seconds) or null",
    );
  });
});

describe("POST /api/keys/:id/rotate — expiry", () => {
  async function expiredKey(app: Hono<AppBindings>) {
    const created = await createKey(app, { name: "old" });
    await env.DB.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?")
      .bind(nowSeconds() - 60, created.body.id)
      .run();
    return created.body.id as string;
  }

  it("keeps a future expiry when none is passed", async () => {
    const app = buildApp();
    const future = nowSeconds() + 86400;
    const created = await createKey(app, { name: "keep", expiresAt: future });
    const res = await fetchJson(app, `/api/keys/${created.body.id}/rotate`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    expect(res.body.expiresAt).toBe(future);
    expect(await storedExpiry(created.body.id)).toBe(future);
  });

  it("refuses to rotate an expired key without a new expiry", async () => {
    const app = buildApp();
    const id = await expiredKey(app);
    const res = await fetchJson(app, `/api/keys/${id}/rotate`, {
      method: "POST",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/has expired/);
  });

  it("rotates an expired key with a new expiry or none", async () => {
    const app = buildApp();
    const id = await expiredKey(app);
    const future = nowSeconds() + 7 * 86400;
    let res = await fetchJson(
      app,
      `/api/keys/${id}/rotate`,
      jsonInit("POST", { expiresAt: future }),
    );
    expect(res.status).toBe(200);
    expect(await storedExpiry(id)).toBe(future);

    res = await fetchJson(
      app,
      `/api/keys/${id}/rotate`,
      jsonInit("POST", { expiresAt: null }),
    );
    expect(res.status).toBe(200);
    expect(await storedExpiry(id)).toBeNull();
  });

  it("rejects an invalid expiry on rotate", async () => {
    const app = buildApp();
    const id = await expiredKey(app);
    const res = await fetchJson(
      app,
      `/api/keys/${id}/rotate`,
      jsonInit("POST", { expiresAt: 1 }),
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("expiresAt must be in the future");
  });
});

describe("DELETE /api/keys/:id", () => {
  it("revokes the key (soft delete)", async () => {
    const app = buildApp();
    const created = await fetchJson(app, "/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "revocable" }),
    });
    const res = await fetchJson(app, `/api/keys/${created.body.id}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(200);

    const row = await env.DB.prepare("SELECT status FROM api_keys WHERE id = ?")
      .bind(created.body.id)
      .first<{ status: string }>();
    expect(row!.status).toBe("revoked");
  });

  it("returns 404 for an unknown key", async () => {
    const app = buildApp();
    const res = await fetchJson(app, "/api/keys/key_nope_000", {
      method: "DELETE",
    });
    expect(res.status).toBe(404);
  });
});

// [fork] W27
const ARCHIVED_ERROR = { error: "API key is archived. Unarchive it first." };

async function newKeyId(app: Hono<AppBindings>): Promise<string> {
  const { status, body } = await createKey(app, { name: "archivable" });
  expect(status).toBe(201);
  return body.id;
}

async function storedState(id: string) {
  return env.DB.prepare("SELECT status, archived_at FROM api_keys WHERE id = ?")
    .bind(id)
    .first<{ status: string; archived_at: number | null }>();
}

async function storedHash(id: string) {
  const row = await env.DB.prepare("SELECT key_hash FROM api_keys WHERE id = ?")
    .bind(id)
    .first<{ key_hash: string }>();
  return row!.key_hash;
}

const post = (app: Hono<AppBindings>, id: string, action: string) =>
  fetchJson(app, `/api/keys/${id}/${action}`, { method: "POST" });

/** A JSON body that archives the key when the handler reads it, after its first lookup. */
function archiveOnRead(method: string, id: string, body: unknown): RequestInit {
  const stream = new ReadableStream(
    {
      async pull(controller) {
        await env.DB.prepare(
          "UPDATE api_keys SET status = 'revoked', archived_at = 123 WHERE id = ?",
        )
          .bind(id)
          .run();
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return {
    ...jsonInit(method, body),
    body: stream,
    duplex: "half",
  } as RequestInit;
}

describe("API key archiving", () => {
  it("archives and revokes in one step, keeping the first archive time", async () => {
    const app = buildApp();
    const id = await newKeyId(app);

    const first = await post(app, id, "archive");
    expect(first.status).toBe(200);
    expect(first.body.key.status).toBe("revoked");
    expect(first.body.key.archivedAt).toEqual(expect.any(Number));

    await env.DB.prepare("UPDATE api_keys SET archived_at = 123 WHERE id = ?")
      .bind(id)
      .run();
    const second = await post(app, id, "archive");
    expect(second.status).toBe(200);
    expect(second.body.key.archivedAt).toBe(123);

    const list = await fetchJson(app, "/api/keys");
    const listed = list.body.keys.find((k: { id: string }) => k.id === id);
    expect(listed.archivedAt).toBe(123);
  });

  it("reports a new key as not archived", async () => {
    const { body } = await createKey(buildApp(), { name: "fresh" });
    expect(body.archivedAt).toBeNull();
  });

  it("unarchives to revoked", async () => {
    const app = buildApp();
    const id = await newKeyId(app);
    await post(app, id, "archive");
    const { status, body } = await post(app, id, "unarchive");
    expect(status).toBe(200);
    expect(body.key.archivedAt).toBeNull();
    expect(body.key.status).toBe("revoked");
  });

  it("unarchive leaves an active key active", async () => {
    const app = buildApp();
    const id = await newKeyId(app);
    const { status, body } = await post(app, id, "unarchive");
    expect(status).toBe(200);
    expect(body.key.status).toBe("active");
  });

  it("audits archive and unarchive", async () => {
    const app = buildApp();
    const id = await newKeyId(app);
    await post(app, id, "archive");
    await post(app, id, "unarchive");
    const { results } = await env.DB.prepare(
      "SELECT action FROM audit_logs WHERE resource_type = 'api_key' AND resource_id = ?",
    )
      .bind(id)
      .all<{ action: string }>();
    expect(results.map((r) => r.action)).toEqual(
      expect.arrayContaining(["archive", "unarchive"]),
    );
  });

  it("refuses to rotate or activate an archived key", async () => {
    const app = buildApp();
    const id = await newKeyId(app);
    await post(app, id, "archive");

    const rotated = await post(app, id, "rotate");
    expect(rotated.status).toBe(409);
    expect(rotated.body).toEqual(ARCHIVED_ERROR);

    const activated = await fetchJson(
      app,
      `/api/keys/${id}`,
      jsonInit("PATCH", { status: "active" }),
    );
    expect(activated.status).toBe(409);
    expect(activated.body).toEqual(ARCHIVED_ERROR);

    expect(await storedState(id)).toEqual({
      status: "revoked",
      archived_at: expect.any(Number),
    });

    await env.DB.prepare("UPDATE api_keys SET expires_at = 1 WHERE id = ?")
      .bind(id)
      .run();
    expect((await post(app, id, "rotate")).status).toBe(409);
  });

  it("allows other edits to an archived key", async () => {
    const app = buildApp();
    const id = await newKeyId(app);
    await post(app, id, "archive");
    const { status, body } = await fetchJson(
      app,
      `/api/keys/${id}`,
      jsonInit("PATCH", { name: "renamed" }),
    );
    expect(status).toBe(200);
    expect(body.key.name).toBe("renamed");
    expect(body.key.archivedAt).toEqual(expect.any(Number));
  });

  it("refuses to rotate when archived mid-request", async () => {
    const app = buildApp();
    const id = await newKeyId(app);
    const hash = await storedHash(id);
    const { status, body } = await fetchJson(
      app,
      `/api/keys/${id}/rotate`,
      archiveOnRead("POST", id, { expiresAt: null }),
    );
    expect(status).toBe(409);
    expect(body).toEqual(ARCHIVED_ERROR);
    expect(await storedState(id)).toEqual({
      status: "revoked",
      archived_at: 123,
    });
    expect(await storedHash(id)).toBe(hash);
  });

  it("refuses to activate when archived mid-request", async () => {
    const app = buildApp();
    const id = await newKeyId(app);
    const { status, body } = await fetchJson(
      app,
      `/api/keys/${id}`,
      archiveOnRead("PATCH", id, { status: "active" }),
    );
    expect(status).toBe(409);
    expect(body).toEqual(ARCHIVED_ERROR);
    expect(await storedState(id)).toEqual({
      status: "revoked",
      archived_at: 123,
    });
  });

  it.each(["archive", "unarchive"])(
    "%s rejects invalid, unknown and other-tenant keys",
    async (action) => {
      const app = buildApp();
      expect((await post(app, "bad!id", action)).status).toBe(400);
      expect((await post(app, "key_missing", action)).status).toBe(404);

      const id = await newKeyId(app);
      // Archived for unarchive, so a tenant leak would change the row.
      if (action === "unarchive") await post(app, id, "archive");
      await env.DB.prepare(
        "UPDATE api_keys SET organization_id = 'org_2' WHERE id = ?",
      )
        .bind(id)
        .run();
      const before = await storedState(id);
      expect((await post(app, id, action)).status).toBe(404);
      expect(await storedState(id)).toEqual(before);
    },
  );
});
