import { describe, it, expect } from "vitest";
import { PRIORITIES, keyPriority, requestPriority } from "~/src/queue/priority";

// [fork] W31
describe("requestPriority", () => {
  it.each([
    [undefined, ["high", "normal", "low"]],
    ["auto", ["high", "normal", "low"]],
    ["priority", ["high", "normal", "low"]],
    ["fast", ["high", "normal", "low"]],
    ["default", ["normal", "normal", "low"]],
    ["flex", ["low", "low", "low"]],
    ["scale", ["high", "normal", "low"]],
    [null, ["high", "normal", "low"]],
    [7, ["high", "normal", "low"]],
  ])("service_tier %s", (tier, expected) => {
    expect(PRIORITIES.map((key) => requestPriority(key, tier))).toEqual(
      expected,
    );
  });
});

describe("keyPriority", () => {
  it("treats a missing or unknown stored priority as normal", () => {
    expect(keyPriority({})).toBe("normal");
    expect(keyPriority({ priority: "urgent" } as never)).toBe("normal");
    expect(keyPriority({ priority: "low" })).toBe("low");
  });
});
