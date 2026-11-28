// [fork] W30: a provider's own image quality levels.
import { describe, expect, it } from "vitest";
import {
  imageTokensFor,
  promptForQuality,
  validateImageQuality,
} from "~/src/requests/image-quality";

const SIGMAS = [1, 0.9, 0.7, 0];
const settings = { imageQuality: { low: { sigmas: SIGMAS, cost: 0.5 } } };

// The setting for Qwen-Image-2.1-Turbo on the m5: 4 steps for low, 6 for
// medium; high and the default keep the server's 8.
const QWEN_TURBO = {
  low: { sigmas: [1, 0.926626, 0.845148, 0.414568, 0], cost: 0.56 },
  medium: {
    sigmas: [1, 0.95418, 0.89508, 0.845148, 0.704534, 0.414568, 0],
    cost: 0.78,
  },
};

describe("promptForQuality", () => {
  it("appends the schedule of the requested quality", () => {
    const prompt = promptForQuality(settings, "low", "a cat");

    const match = /^a cat <sd_cpp_extra_args>(.*)<\/sd_cpp_extra_args>$/.exec(
      prompt,
    );
    expect(JSON.parse(match![1])).toEqual({
      sample_params: { custom_sigmas: SIGMAS },
    });
  });

  it.each([
    "medium",
    "standard",
    "high",
    "hd",
    "auto",
    "ultra",
    null,
    undefined,
  ])(
    "leaves the prompt alone for quality %s, which has no schedule",
    (quality) => {
      expect(promptForQuality(settings, quality, "a cat")).toBe("a cat");
    },
  );

  it("uses the medium schedule for standard", () => {
    const medium = { imageQuality: { medium: { sigmas: SIGMAS, cost: 1 } } };

    expect(promptForQuality(medium, "standard", "a cat")).toContain(
      "custom_sigmas",
    );
  });

  it("leaves the prompt alone for a provider without the setting", () => {
    expect(promptForQuality({}, "low", "a cat")).toBe("a cat");
  });
});

describe("imageTokensFor", () => {
  it("keeps OpenAI's counts for a provider without the setting", () => {
    expect(imageTokensFor({}, { size: "1024x1024", quality: "low" })).toBe(272);
  });

  it("charges a listed quality its share of the full price", () => {
    expect(
      imageTokensFor(settings, { size: "1024x1024", quality: "low" }),
    ).toBe(2080);
  });

  it.each(["medium", "standard", "high", "auto", undefined])(
    "charges the full price for quality %s, which renders at full steps",
    (quality) => {
      expect(imageTokensFor(settings, { size: "1024x1024", quality })).toBe(
        4160,
      );
    },
  );

  it("charges every quality the same when none is listed", () => {
    expect(
      imageTokensFor(
        { imageQuality: {} },
        { size: "1024x1024", quality: "low" },
      ),
    ).toBe(4160);
  });

  it("scales by size and rounds up per image before counting images", () => {
    // 512x512 is 1040 tokens at full price; 0.333 of it is 346.32 per image.
    const third = { imageQuality: { low: { sigmas: SIGMAS, cost: 0.333 } } };

    expect(
      imageTokensFor(third, { size: "512x512", quality: "low", n: 3 }),
    ).toBe(347 * 3);
  });
});

describe("the Qwen-Image-2.1-Turbo setting", () => {
  const turbo = { imageQuality: QWEN_TURBO };

  it.each([
    ["low", 4, 2330],
    ["medium", 6, 3245],
    ["standard", 6, 3245],
  ])("renders %s in %i steps at its price", (quality, steps, tokens) => {
    const prompt = promptForQuality(turbo, quality, "a cat");
    const native = /<sd_cpp_extra_args>(.*)<\/sd_cpp_extra_args>/.exec(prompt);

    expect(JSON.parse(native![1]).sample_params.custom_sigmas).toHaveLength(
      steps + 1,
    );
    expect(imageTokensFor(turbo, { size: "1024x1024", quality })).toBe(tokens);
  });

  it.each(["high", "hd", "auto", "ultra", null, undefined])(
    "keeps the server's 8 steps at the full price for quality %s",
    (quality) => {
      expect(promptForQuality(turbo, quality, "a cat")).toBe("a cat");
      expect(imageTokensFor(turbo, { size: "1024x1024", quality })).toBe(4160);
    },
  );
});

describe("validateImageQuality", () => {
  it.each([{}, settings.imageQuality, QWEN_TURBO])("accepts %j", (value) => {
    expect(validateImageQuality(value)).toEqual(value);
  });

  it.each([
    ["not an object", ["low"]],
    ["null", null],
    ["an unknown quality", { ultra: { sigmas: SIGMAS, cost: 1 } }],
    ["an entry that is not an object", { low: 4 }],
    ["an unknown field", { low: { sigmas: SIGMAS, cost: 1, width: 4096 } }],
    ["missing sigmas", { low: { cost: 1 } }],
    ["too few sigmas", { low: { sigmas: [0], cost: 1 } }],
    [
      "more than 8 steps",
      { low: { sigmas: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0], cost: 1 } },
    ],
    [
      "a sigma that is not a number",
      { low: { sigmas: [1, "0.5", 0], cost: 1 } },
    ],
    ["sigmas that do not fall", { low: { sigmas: [1, 1, 0], cost: 1 } }],
    ["sigmas that do not end in 0", { low: { sigmas: [1, 0.5], cost: 1 } }],
    ["a missing cost", { low: { sigmas: SIGMAS } }],
    ["a cost of 0", { low: { sigmas: SIGMAS, cost: 0 } }],
    ["a cost above 1", { low: { sigmas: SIGMAS, cost: 1.5 } }],
  ])("rejects %s", (_, value) => {
    expect(() => validateImageQuality(value)).toThrow("settings.imageQuality");
  });
});
