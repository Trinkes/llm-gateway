// [fork] W24: running vs queued calls on the Live page.
import { describe, expect, it } from "vitest";
import {
  inFlightEntries,
  inFlightLabel,
  type InFlightCall,
} from "~/src/live/in-flight";

function call(over: Partial<InFlightCall>): InFlightCall {
  return {
    id: "c",
    provider: "local-m5-image",
    model: "qwen-image",
    kind: "image",
    label: "Image generation",
    keyName: null,
    startedAt: 0,
    ...over,
  };
}

describe("inFlightEntries", () => {
  it("queues image calls per provider behind the oldest one", () => {
    const entries = inFlightEntries(
      [
        call({ id: "edit", label: "Image edit", startedAt: 20_000 }),
        call({ id: "gen", startedAt: 1_000 }),
        call({ id: "third", startedAt: 30_000 }),
        call({ id: "other", provider: "cloud-image", startedAt: 25_000 }),
      ],
      61_000,
    );
    expect(
      entries.map((e) => [e.id, e.state, e.position, e.elapsedMs]),
    ).toEqual([
      ["gen", "running", 0, 60_000],
      ["edit", "queued", 1, 41_000],
      ["other", "running", 0, 36_000],
      ["third", "queued", 2, 31_000],
    ]);
  });

  it("runs calls of parallel kinds side by side", () => {
    const entries = inFlightEntries(
      [
        call({ id: "b", kind: "chat", provider: "local-m5", startedAt: 5 }),
        call({ id: "a", kind: "chat", provider: "local-m5", startedAt: 5 }),
        call({ id: "s", kind: "speech", provider: "tts", startedAt: 9 }),
      ],
      4,
    );
    expect(entries.map((e) => [e.id, e.state, e.position, e.unit])).toEqual([
      ["a", "running", 0, "tokens"],
      ["b", "running", 0, "tokens"],
      ["s", "running", 0, null],
    ]);
    // A clock behind the start never shows a negative age.
    expect(entries[0].elapsedMs).toBe(0);
  });

  it("is empty without calls", () => {
    expect(inFlightEntries([], 1)).toEqual([]);
  });
});

describe("inFlightLabel", () => {
  it("prefers the route's label, else the kind's", () => {
    expect(inFlightLabel("image", "Image edit")).toBe("Image edit");
    expect(inFlightLabel("transcription")).toBe("Transcription");
    expect(inFlightLabel("mystery")).toBe("mystery");
  });
});
