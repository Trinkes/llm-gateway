// [fork] W31: links to the queue pages.
import { queuePath } from "../../../dashboard/src/lib/queues";
import { describe, expect, it } from "vitest";

describe("queuePath", () => {
  it("encodes both parts", () => {
    expect(queuePath("IMAGEGEN", "image")).toBe("/queues/IMAGEGEN/image");
    expect(queuePath("IMAGEGEN", "a/b")).toBe("/queues/IMAGEGEN/a%2Fb");
  });
});
