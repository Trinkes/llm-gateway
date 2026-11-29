// [fork] W24: Live page in-flight card, backend lines and busy bands.
import type {
  BackendStatus,
  InFlightEntry,
  ModelActivity,
} from "../../../dashboard/src/lib/api";
import {
  backendActivity,
  backendHealth,
  bandLegend,
  busyBands,
  fmtElapsed,
  inFlightCounts,
  entryPriorityText,
  inFlightState,
  priorityText,
  queueLine,
} from "../../../dashboard/src/lib/liveInFlight";
import { modelColor } from "../../../dashboard/src/lib/liveModels";
import { describe, expect, it } from "vitest";

function entry(over: Partial<InFlightEntry> = {}): InFlightEntry {
  return {
    id: "e",
    provider: "img",
    model: "qwen-image",
    kind: "image",
    label: "Image edit",
    keyName: null,
    unit: "images",
    startedAt: 0,
    state: "running",
    position: 0,
    priority: null,
    effectivePriority: null,
    elapsedMs: 0,
    ...over,
  };
}

function model(over: Partial<ModelActivity> = {}): ModelActivity {
  return {
    provider: "img",
    kind: "image",
    unit: "images",
    label: "img · Image",
    busy: [],
    requests: 0,
    errors: 0,
    latencyAvgMs: null,
    tokensInput: 0,
    tokensOutput: 0,
    units: 0,
    ...over,
  };
}

function backend(over: Partial<BackendStatus> = {}): BackendStatus {
  return {
    provider: "img",
    binding: "SDCPP",
    health: "unknown",
    checkedAt: null,
    activity: "idle",
    running: 0,
    queued: 0,
    longestMs: null,
    lastError: null,
    ...over,
  };
}

describe("fmtElapsed", () => {
  it("reads in seconds, minutes or hours", () => {
    expect(fmtElapsed(-5)).toBe("0 s");
    expect(fmtElapsed(45_900)).toBe("45 s");
    expect(fmtElapsed(125_000)).toBe("2 min 05 s");
    expect(fmtElapsed(3_780_000)).toBe("1 h 03 min");
  });
});

describe("inFlightState and inFlightCounts", () => {
  it("names the queue position and counts states", () => {
    const queued = entry({ state: "queued", position: 2 });
    expect(inFlightState(entry())).toBe("In progress");
    expect(inFlightState(queued)).toBe("Queued #2");
    expect(inFlightCounts([entry(), queued, queued])).toEqual({
      inProgress: 1,
      queued: 2,
    });
  });
});

describe("backendActivity and backendHealth", () => {
  it("maps each state to a badge", () => {
    expect(backendActivity(backend())).toEqual({ tone: "gray", text: "Idle" });
    expect(backendActivity(backend({ activity: "busy", running: 1 }))).toEqual({
      tone: "blue",
      text: "1 in progress",
    });
    expect(
      backendActivity(backend({ activity: "queued", running: 1, queued: 2 })),
    ).toEqual({ tone: "amber", text: "1 in progress · 2 in gateway queue" });
    expect(backendHealth(backend({ health: "ok" })).tone).toBe("green");
    expect(backendHealth(backend({ health: "down" })).text).toBe("Down");
    expect(backendHealth(backend()).text).toBe("Not checked");
  });
});

describe("busyBands", () => {
  const busy = (ts: number, value: number) => ({
    ts,
    busy: value,
    busyMax: null,
  });

  it("merges touching busy buckets and extends them with calls in flight", () => {
    const models = [
      model({
        busy: [busy(100, 1), busy(110, 0.4), busy(120, 0), busy(130, 1)],
      }),
      model({
        provider: "halogen",
        kind: "chat",
        unit: "tokens",
        busy: [busy(100, 1)],
      }),
      model({ provider: "idle", kind: null, unit: null }),
    ];
    const keys = ["img|image", "halogen|chat", "idle|"];
    const bands = busyBands(
      models,
      [
        entry({ startedAt: 135_000 }),
        entry({ id: "c", kind: "chat", unit: "tokens", startedAt: 0 }),
      ],
      10,
      150_000,
    );
    expect(bands).toEqual([
      {
        key: "img|image",
        label: "img · Image",
        color: modelColor("img|image", keys),
        from: 100_000,
        to: 120_000,
      },
      {
        key: "img|image",
        label: "img · Image",
        color: modelColor("img|image", keys),
        from: 130_000,
        to: 150_000,
      },
    ]);
    expect(bandLegend(bands)).toEqual([
      { key: "img|image", label: "img · Image", color: bands[0].color },
    ]);
  });

  it("bands a call of a kind with no finished request yet", () => {
    const bands = busyBands(
      [model({ provider: "tts", kind: null, unit: null })],
      [
        entry({
          provider: "tts",
          kind: "speech",
          label: "Speech",
          unit: null,
          startedAt: 5_000,
        }),
        entry({
          id: "b",
          provider: "stt",
          kind: "transcription",
          label: "Transcription",
          unit: null,
          startedAt: 5_000,
        }),
      ],
      10,
      9_000,
    );
    expect(bands.map((b) => [b.key, b.label, b.from, b.to])).toEqual([
      ["stt|transcription", "stt · Transcription", 5_000, 9_000],
      ["tts|speech", "tts · Speech", 5_000, 9_000],
    ]);
    expect(busyBands([], [], 10, 0)).toEqual([]);
  });
});

describe("priorityText", () => {
  it("shows both levels only when waiting raised one", () => {
    expect(priorityText("low", "normal")).toBe("low → normal");
    expect(priorityText("high", "high")).toBe("high");
    expect(entryPriorityText(entry())).toBe("—");
    expect(
      entryPriorityText(
        entry({ priority: "low", effectivePriority: "normal" }),
      ),
    ).toBe("low → normal");
  });
});

describe("queueLine", () => {
  const q = {
    binding: "IMAGEGEN",
    kind: "image",
    label: "Image",
    limit: 1,
    running: 0,
    waiting: 2,
    held: 1,
  };
  it("counts places as running plus held", () => {
    expect(queueLine(q)).toBe(
      "IMAGEGEN · Image — 1/1 places · 2 waiting · 1 held after a disconnect",
    );
  });
  it("leaves out held when nothing is held", () => {
    expect(queueLine({ ...q, running: 1, held: 0 })).toBe(
      "IMAGEGEN · Image — 1/1 places · 2 waiting",
    );
  });
});

describe("busyBands with queued calls", () => {
  it("skips a call that is still queued", () => {
    expect(
      busyBands([], [entry({ state: "queued", position: 1 })], 10, 9_000),
    ).toEqual([]);
  });
});
