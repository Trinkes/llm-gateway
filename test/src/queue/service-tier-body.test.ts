import { describe, expect, it } from "vitest";
import { takeServiceTier } from "~/src/queue/service-tier-body";

// [fork] W31
describe("takeServiceTier with JSON", () => {
  it.each(["flex", "default", 3, null, { a: 1 }])(
    "returns %j and the same body without the field",
    (tier) => {
      const rest = { model: "m", messages: [{ service_tier: "kept" }] };
      const taken = takeServiceTier(
        JSON.stringify({ service_tier: tier, ...rest }),
      );
      expect(taken.tier).toEqual(tier);
      expect(taken.body).toBe(JSON.stringify(rest));
    },
  );

  it.each([
    '{ "model": "m" }',
    '{"service_tier": "flex"',
    "",
    "null",
    '"service_tier"',
    '[{"service_tier":"flex"}]',
  ])("returns %j unchanged", (body) => {
    expect(takeServiceTier(body)).toEqual({ tier: undefined, body });
  });

  it("returns other body types unchanged", () => {
    const body = new Uint8Array([1, 2]);
    const taken = takeServiceTier(body);
    expect(taken.tier).toBeUndefined();
    expect(taken.body).toBe(body);
  });
});

describe("takeServiceTier with a form", () => {
  const file = () =>
    new File(["tier"], "tier.txt", { type: "application/x-tier" });

  async function expectOtherFields(body: BodyInit) {
    const form = body as FormData;
    expect([...form.keys()]).toEqual(["model", "image", "image"]);
    expect(form.get("model")).toBe("m");
    const images = form.getAll("image") as unknown as File[];
    expect(images[0]).toBe("text");
    expect(images[1].name).toBe("tier.txt");
    expect(images[1].type).toBe("application/x-tier");
    expect(await images[1].text()).toBe("tier");
  }

  it.each<[string, (string | File)[], unknown]>([
    ["one text value", ["flex"], "flex"],
    ["no value", [], undefined],
    ["repeated values", ["flex", "flex"], undefined],
    ["a file", [file()], undefined],
  ])("handles %s and keeps the other fields", async (_, values, tier) => {
    const form = new FormData();
    form.append("model", "m");
    for (const value of values) {
      // The overloads take text or a file, not either.
      if (typeof value === "string") form.append("service_tier", value);
      else form.append("service_tier", value, value.name);
    }
    form.append("image", "text");
    form.append("image", file(), "tier.txt");

    const taken = takeServiceTier(form);
    expect(taken.tier).toBe(tier);
    await expectOtherFields(taken.body);
    expect(form.getAll("service_tier")).toHaveLength(values.length);
  });
});
