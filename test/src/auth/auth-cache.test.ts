// [fork] W33: only finished auth instances are shared between requests.
import { createAuth } from "@contentgrowth/content-auth/backend";
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthFor } from "~/src/auth/setup";
import { getAuthSecret } from "~/src/bootstrap/secrets";

vi.mock("@contentgrowth/content-auth/backend", () => ({
  createAuth: vi.fn(() => ({ $context: Promise.resolve({}) })),
}));
vi.mock("~/src/bootstrap/secrets", () => ({
  getAuthSecret: vi.fn(async () => "test-secret"),
}));

const never = new Promise<never>(() => {});

function settles<T>(promise: Promise<T>): Promise<T | "stuck"> {
  return Promise.race([
    promise,
    new Promise<"stuck">((r) => setTimeout(() => r("stuck"), 200)),
  ]);
}

beforeEach(() => {
  vi.mocked(createAuth).mockClear();
});

describe("getAuthFor", () => {
  it("is not blocked by a request that ended while reading the secret", async () => {
    const e = { ...env, BASE_URL: "https://secret.test" } as Env;
    vi.mocked(getAuthSecret).mockReturnValueOnce(never);
    void getAuthFor(e);
    expect(await settles(getAuthFor(e))).not.toBe("stuck");
  });

  it("is not blocked by a request that ended while auth was initialising", async () => {
    const e = { ...env, BASE_URL: "https://init.test" } as Env;
    vi.mocked(createAuth).mockReturnValueOnce({ $context: never } as never);
    void getAuthFor(e);
    await new Promise((r) => setTimeout(r, 10));
    const auth = await settles(getAuthFor(e));
    expect(auth).not.toBe("stuck");
    expect(
      await settles((auth as { $context: Promise<object> }).$context),
    ).toEqual({});
  });

  it("reuses a finished instance and keeps at most 16", async () => {
    const e = { ...env, BASE_URL: undefined } as unknown as Env;
    const origin = (i: number) => `https://o${i}.test`;
    const first = await getAuthFor(e, origin(0));
    expect(await getAuthFor(e, origin(0))).toBe(first);
    expect(createAuth).toHaveBeenCalledTimes(1);
    for (let i = 1; i <= 16; i++) await getAuthFor(e, origin(i));
    expect(await getAuthFor(e, origin(0))).not.toBe(first);
  });
});
