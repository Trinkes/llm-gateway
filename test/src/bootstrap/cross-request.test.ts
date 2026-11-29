// [fork] W33: work started by one request must never be awaited by another.
// When a request ends early its pending promises never settle, so a cached
// one would break every later request in that isolate.
import { describe, expect, it } from "vitest";
import { ensureBootstrapped } from "~/src/bootstrap";
import { getAuthSecret, getEncryptionKey } from "~/src/bootstrap/secrets";

/** Env whose first D1 read never settles, like one of a request that ended. */
function stuckOnceEnv(): { env: Env; reads: () => number } {
  let reads = 0;
  const statement = {
    bind: () => statement,
    first: () =>
      ++reads === 1
        ? new Promise(() => {})
        : Promise.resolve({ id: "usr", value: "stored" }),
    run: async () => ({}),
  };
  const DB = { prepare: () => statement, batch: async () => [] };
  return { env: { DB } as unknown as Env, reads: () => reads };
}

function settles<T>(promise: Promise<T>): Promise<T | "stuck"> {
  return Promise.race([
    promise,
    new Promise<"stuck">((r) => setTimeout(() => r("stuck"), 200)),
  ]);
}

describe("a request that ended during startup work", () => {
  it.each([
    ["auth secret", getAuthSecret],
    ["encryption key", getEncryptionKey],
  ])("does not block later reads of the %s", async (_name, read) => {
    const { env, reads } = stuckOnceEnv();
    void read(env);
    expect(await settles(read(env))).toBe("stored");
    const before = reads();
    expect(await read(env)).toBe("stored");
    expect(reads()).toBe(before); // the finished value is cached
  });

  it("does not block later bootstraps", async () => {
    const { env, reads } = stuckOnceEnv();
    void ensureBootstrapped(env);
    expect(await settles(ensureBootstrapped(env))).toBeUndefined();
    const before = reads();
    await ensureBootstrapped(env);
    expect(reads()).toBe(before); // runs once per isolate after it succeeded
  });
});
