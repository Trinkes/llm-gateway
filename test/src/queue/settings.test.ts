import { describe, it, expect, vi, afterEach } from "vitest";
import { defaultTenantSettings } from "~/src/db/tenant";
import {
  configuredQueues,
  parseQueueInput,
  queueDefaults,
  queueForCall,
  queueKey,
} from "~/src/queue/settings";

// [fork] W31
const vpc = { transport: "vpc", vpcBinding: "IMAGEGEN" };

function withRows(rows: Record<string, unknown>) {
  return { ...defaultTenantSettings(), ...rows };
}

afterEach(() => vi.restoreAllMocks());

describe("queueDefaults", () => {
  it("fills in defaults, with the hold depending on the kind", () => {
    expect(queueDefaults("chat")).toEqual({
      maxWaiting: 100,
      keepaliveWaitS: 600,
      plainWaitS: 90,
      levelUpS: 120,
      holdS: 0,
    });
    expect(queueDefaults("image").holdS).toBe(180);
  });
});

describe("parseQueueInput", () => {
  it.each([
    ["limit", 1, 64],
    ["maxWaiting", 1, 500],
    ["keepaliveWaitS", 10, 900],
    ["plainWaitS", 5, 90],
    ["levelUpS", 10, 900],
    ["holdS", 0, 900],
  ])("%s must be a whole number from %i to %i", (field, min, max) => {
    for (const ok of [min, max])
      expect(parseQueueInput({ limit: 1, [field]: ok })).toMatchObject({
        [field]: ok,
      });
    for (const bad of [min - 1, max + 1, min + 0.5, "1"])
      expect(parseQueueInput({ limit: 1, [field]: bad })).toEqual({
        error: `${field} must be a whole number from ${min} to ${max}`,
      });
  });

  it("requires limit and rejects unknown fields and non-objects", () => {
    expect(parseQueueInput({})).toEqual({
      error: "limit must be a whole number from 1 to 64",
    });
    expect(parseQueueInput({ limit: 1, x: 1 })).toEqual({
      error: "Unknown field x",
    });
    expect(parseQueueInput({ limit: 1, revision: 5 })).toEqual({
      error: "Unknown field revision",
    });
    for (const bad of [null, [], "x", 3])
      expect(parseQueueInput(bad)).toEqual({
        error: "Body must be a JSON object",
      });
  });

  it.each(["toString", "constructor", "__proto__"])(
    "rejects %s, a name every object inherits",
    (name) => {
      // JSON.parse, like a request body: it makes even __proto__ a plain field.
      const body = JSON.parse(`{ "limit": 1, "${name}": 1 }`);
      expect(parseQueueInput(body)).toEqual({ error: `Unknown field ${name}` });
    },
  );

  it("keeps only the given fields", () => {
    expect(parseQueueInput({ limit: 2, holdS: 5 })).toEqual({
      limit: 2,
      holdS: 5,
    });
  });
});

describe("configuredQueues", () => {
  it("splits the key and fills in defaults", () => {
    const settings = withRows({
      [queueKey("IMAGEGEN", "image")]: { revision: 7, limit: 2, holdS: 30 },
    });
    expect(configuredQueues(settings)).toEqual([
      {
        binding: "IMAGEGEN",
        kind: "image",
        revision: 7,
        input: { limit: 2, holdS: 30 },
        settings: { ...queueDefaults("image"), limit: 2, holdS: 30 },
      },
    ]);
  });

  it("works on a record holding only queue rows", () => {
    const rows = { "queue:A:chat": { revision: 1, limit: 3 } };
    expect(configuredQueues(rows)).toHaveLength(1);
  });

  it("logs and skips invalid rows, keeping the valid ones", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const settings = withRows({
      "queue:GOOD:chat": { revision: 1, limit: 1 },
      "queue:BAD:chat": { revision: 1, limit: 0 },
      "queue:NOREV:chat": { limit: 1 },
      "queue:STRREV:chat": { revision: "1", limit: 1 },
      "queue:GOOD:nokind": { revision: 1, limit: 1 },
      "queue:lower:chat": { revision: 1, limit: 1 },
      "queue:GOOD:chat:extra": { revision: 1, limit: 1 },
      "queue:NULL:chat": null,
    });
    expect(configuredQueues(settings).map((q) => q.binding)).toEqual(["GOOD"]);
    expect(error).toHaveBeenCalledTimes(7);
  });
});

describe("queueForCall", () => {
  const settings = withRows({
    "queue:IMAGEGEN:image": { revision: 3, limit: 1 },
  });

  it("finds the queue of a vpc provider's binding and kind", () => {
    expect(queueForCall(settings, vpc, "image")).toMatchObject({
      binding: "IMAGEGEN",
      kind: "image",
      revision: 3,
    });
  });

  it("is null for a public provider, another kind or another binding", () => {
    expect(queueForCall(settings, { transport: "public" }, "image")).toBeNull();
    expect(queueForCall(settings, {}, "image")).toBeNull();
    expect(queueForCall(settings, vpc, "chat")).toBeNull();
    expect(
      queueForCall(settings, { ...vpc, vpcBinding: "OTHER" }, "image"),
    ).toBeNull();
  });

  it("is null for an invalid stored queue", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = withRows({ "queue:IMAGEGEN:image": { limit: 1 } });
    expect(queueForCall(bad, vpc, "image")).toBeNull();
  });
});
