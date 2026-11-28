import { env } from "cloudflare:test";
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  vi,
  afterEach,
} from "vitest";
import { TenantService } from "~/src/db/tenant";

// [fork] W31
const ORG = "org_tenant_svc";
const OTHER = "org_tenant_svc_other";

async function seed(org: string, rows: Record<string, unknown>) {
  await env.DB.batch(
    Object.entries(rows).map(([key, value]) =>
      env.DB.prepare(
        "INSERT INTO tenant_settings (organization_id, key, value, updated_at) VALUES (?, ?, ?, 1) ON CONFLICT(organization_id, key) DO UPDATE SET value = excluded.value",
      ).bind(org, key, JSON.stringify(value)),
    ),
  );
}

async function stored(org: string): Promise<Record<string, unknown>> {
  const { results } = await env.DB.prepare(
    "SELECT key, value FROM tenant_settings WHERE organization_id = ?",
  )
    .bind(org)
    .all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, JSON.parse(r.value)]));
}

beforeAll(async () => {
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS tenant_settings (organization_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (organization_id, key));",
  );
});

beforeEach(async () => {
  await env.DB.prepare(
    "DELETE FROM tenant_settings WHERE organization_id IN (?, ?)",
  )
    .bind(ORG, OTHER)
    .run();
});

afterEach(() => vi.restoreAllMocks());

describe("TenantService.updateSettings", () => {
  it("writes only the patched keys and returns the merged settings", async () => {
    await seed(ORG, {
      spendDisabledUntil: 99,
      "queue:A:chat": { revision: 1, limit: 2 },
    });
    const merged = await new TenantService(env.DB).updateSettings(ORG, {
      power: { pricePerKwh: 1 } as never,
    });
    expect(await stored(ORG)).toEqual({
      spendDisabledUntil: 99,
      "queue:A:chat": { revision: 1, limit: 2 },
      power: { pricePerKwh: 1 },
    });
    expect(merged.spendDisabledUntil).toBe(99);
    expect(merged.power).toEqual({ pricePerKwh: 1 });
    expect(merged.rateLimit).toBeDefined();
  });

  it("writes nothing for an empty patch", async () => {
    const batch = vi.spyOn(env.DB, "batch");
    await new TenantService(env.DB).updateSettings(ORG, {});
    expect(batch).not.toHaveBeenCalled();
    expect(await stored(ORG)).toEqual({});
  });

  it("keeps changes made between its read and its write", async () => {
    await seed(ORG, {
      "queue:A:chat": { revision: 1, limit: 2 },
      "queue:B:chat": { revision: 1, limit: 2 },
    });
    const realBatch = env.DB.batch.bind(env.DB);
    vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
      await seed(ORG, {
        spendDisabledUntil: 5,
        "queue:A:chat": { revision: 2, limit: 9 },
      });
      await env.DB.prepare(
        "DELETE FROM tenant_settings WHERE organization_id = ? AND key = ?",
      )
        .bind(ORG, "queue:B:chat")
        .run();
      return realBatch(statements);
    });
    await new TenantService(env.DB).updateSettings(ORG, {
      defaultModel: "m",
    });
    expect(await stored(ORG)).toEqual({
      defaultModel: "m",
      spendDisabledUntil: 5,
      "queue:A:chat": { revision: 2, limit: 9 },
    });
  });
});

describe("TenantService.putSetting and deleteSetting", () => {
  it("keeps both of two concurrent puts for different queues", async () => {
    const service = new TenantService(env.DB);
    await Promise.all([
      service.putSetting(ORG, "queue:A:chat", { revision: 1, limit: 1 }),
      service.putSetting(ORG, "queue:B:image", { revision: 2, limit: 2 }),
    ]);
    expect(Object.keys(await stored(ORG)).sort()).toEqual([
      "queue:A:chat",
      "queue:B:image",
    ]);
  });

  it("replaces an existing value", async () => {
    const service = new TenantService(env.DB);
    await service.putSetting(ORG, "k", 1);
    await service.putSetting(ORG, "k", 2);
    expect(await stored(ORG)).toEqual({ k: 2 });
  });

  it("deletes only its own key in its own organization", async () => {
    const service = new TenantService(env.DB);
    await seed(ORG, { k: 1, other: 2 });
    await seed(OTHER, { k: 3 });
    expect(await service.deleteSetting(ORG, "k")).toBe(true);
    expect(await service.deleteSetting(ORG, "k")).toBe(false);
    expect(await stored(ORG)).toEqual({ other: 2 });
    expect(await stored(OTHER)).toEqual({ k: 3 });
  });
});
