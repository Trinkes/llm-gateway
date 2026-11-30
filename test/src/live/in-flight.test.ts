// [fork] W24: running vs queued calls on the Live page.
import { describe, expect, it } from "vitest";
import {
  IN_FLIGHT_MAX_AGE_MS,
  inFlightEntries,
  inFlightLabel,
  type InFlightCall,
} from "~/src/live/in-flight";
import type { SchedulerEntry } from "~/src/queue/types";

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

function sched(
  over: Partial<SchedulerEntry> & Pick<SchedulerEntry, "id">,
): SchedulerEntry {
  return {
    binding: "IMAGEGEN",
    kind: "image",
    keyName: null,
    model: "qwen-image",
    label: "Image generation",
    state: "running",
    priority: "normal",
    effectivePriority: "normal",
    position: 0,
    arrivedAt: 0,
    grantedAt: 0,
    ...over,
  };
}

describe("inFlightEntries", () => {
  it("shows calls outside the scheduler as running with no priority", () => {
    const entries = inFlightEntries(
      [
        call({ id: "edit", label: "Image edit", startedAt: 20_000 }),
        call({ id: "gen", startedAt: 1_000 }),
      ],
      61_000,
      { queues: [], entries: [] },
    );
    expect(
      entries.map((e) => [
        e.id,
        e.state,
        e.position,
        e.priority,
        e.effectivePriority,
        e.elapsedMs,
      ]),
    ).toEqual([
      ["gen", "running", 0, null, null, 60_000],
      ["edit", "running", 0, null, null, 41_000],
    ]);
  });

  it("joins by id: waiting is queued at the scheduler's position", () => {
    const entries = inFlightEntries(
      [
        call({ id: "a", startedAt: 1 }),
        call({ id: "b", startedAt: 2 }),
        call({ id: "c", startedAt: 3 }),
        call({ id: "d", startedAt: 4 }),
      ],
      10,
      {
        queues: [],
        entries: [
          sched({ id: "a", priority: "high", effectivePriority: "high" }),
          sched({
            id: "b",
            state: "waiting",
            position: 2,
            priority: "low",
            effectivePriority: "normal",
          }),
          sched({ id: "c", state: "waiting", position: 1 }),
          // Held after a disconnect, but the call still has a row.
          sched({
            id: "d",
            state: "held",
            priority: "low",
            effectivePriority: "low",
          }),
          sched({ id: "gone", state: "waiting", position: 3 }),
        ],
      },
    );
    expect(
      entries.map((e) => [
        e.id,
        e.state,
        e.position,
        e.priority,
        e.effectivePriority,
      ]),
    ).toEqual([
      ["a", "running", 0, "high", "high"],
      ["b", "queued", 2, "low", "normal"],
      ["c", "queued", 1, "normal", "normal"],
      ["d", "running", 0, "low", "low"],
    ]);
  });

  it("runs every call without scheduler state, whatever its kind", () => {
    const entries = inFlightEntries(
      [
        call({ id: "b", kind: "chat", provider: "local-m5", startedAt: 5 }),
        call({ id: "a", kind: "chat", provider: "local-m5", startedAt: 5 }),
        call({ id: "s", kind: "speech", provider: "tts", startedAt: 9 }),
        call({ id: "i", startedAt: 9 }),
      ],
      4,
      null,
    );
    expect(entries.map((e) => [e.id, e.state, e.position, e.unit])).toEqual([
      ["a", "running", 0, "tokens"],
      ["b", "running", 0, "tokens"],
      ["i", "running", 0, "images"],
      ["s", "running", 0, "characters"], // [fork] W35,
    ]);
    // A clock behind the start never shows a negative age.
    expect(entries[0].elapsedMs).toBe(0);
  });

  it("leaves out only the calls the scheduler has lost", () => {
    const calls = [
      call({ id: "a-lost" }),
      call({ id: "b-scheduled" }),
      call({ id: "c-unqueued", kind: "embedding" }),
    ];
    const entries = inFlightEntries(calls, 1_000, {
      queues: [],
      entries: [sched({ id: "b-scheduled" })],
      lost: ["a-lost", "unknown"],
    });
    expect(entries.map((e) => e.id)).toEqual(["b-scheduled", "c-unqueued"]);
  });

  it("is empty without calls", () => {
    expect(inFlightEntries([], 1, null)).toEqual([]);
  });

  it("keeps calls for 30 minutes", () => {
    expect(IN_FLIGHT_MAX_AGE_MS).toBe(30 * 60_000);
  });
});

describe("inFlightLabel", () => {
  it("prefers the route's label, else the kind's", () => {
    expect(inFlightLabel("image", "Image edit")).toBe("Image edit");
    expect(inFlightLabel("transcription")).toBe("Transcription");
    expect(inFlightLabel("mystery")).toBe("mystery");
  });
});
