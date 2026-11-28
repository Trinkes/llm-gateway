// [fork] W29: the largest image a request may ask for.
import { describe, expect, it } from "vitest";
import { imageSizeError } from "~/src/requests/image-size";

describe("imageSizeError", () => {
  it.each([
    undefined,
    null,
    "auto",
    "512x512",
    "1024x1024",
    "1536x1024",
    "1024x1536",
  ])("allows %j", (size) => {
    expect(imageSizeError(size)).toBeUndefined();
  });

  it.each(["2048x2048", "1536x1025", "1025x1536", "1254x1255"])(
    "refuses %s for its pixel count",
    (size) => {
      expect(imageSizeError(size)).toMatch(/too large/);
    },
  );

  it.each(["1537x512", "512x1537"])(
    "refuses %s for its longest side, though its area is small",
    (size) => {
      expect(imageSizeError(size)).toMatch(/too large/);
    },
  );

  it.each(["16:9", "big", 42, "0x1024", "9".repeat(400) + "x1"])(
    "refuses %j as malformed",
    (size) => {
      expect(imageSizeError(size)).toBe("size must be WIDTHxHEIGHT or auto");
    },
  );
});
