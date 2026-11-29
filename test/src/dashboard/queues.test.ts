// [fork] W31: helpers of the queue pages.
import type {
  QueueHistory,
  QueuesResponse,
  QueueStats,
  SchedulerEntry,
  SchedulerState,
} from "../../../dashboard/src/lib/api";
import {
  addBlocker,
  addableBindings,
  backendName,
  editQueueForm,
  entryElapsedMs,
  entryStateText,
  findQueue,
  fmtWait,
  freeKinds,
  fromQueueForm,
  keyLabel,
  kindLabel,
  outcomeLabel,
  QUEUE_FIELDS,
  queueApiPath,
  queueAvailability,
  queueCounts,
  queueEntries,
  queueInputToSave,
  queuePath,
  toQueueForm,
  waitPoints,
  waitTick,
  withoutQueue,
  withSavedQueue,
} from "../../../dashboard/src/lib/queues";
import { parseQueueInput } from "../../../src/queue/settings";
import { describe, expect, it } from "vitest";

const DEFAULTS = {
  maxWaiting: 100,
  keepaliveWaitS: 600,
  plainWaitS: 90,
  levelUpS: 120,
  holdS: 0,
};

const KINDS: QueuesResponse["kinds"] = [
  { kind: "chat", unit: "tokens", label: "Chat", defaults: DEFAULTS },
  {
    kind: "image",
    unit: "images",
    label: "Image",
    defaults: { ...DEFAULTS, holdS: 180 },
  },
];

function queue(
  binding: string,
  kind: string,
  input: QueuesResponse["queues"][number]["input"] = { limit: 1 },
): QueuesResponse["queues"][number] {
  return {
    binding,
    kind,
    revision: 1,
    input,
    settings: { ...DEFAULTS, ...input },
    allowed: true,
  };
}

function response(queues: QueuesResponse["queues"] = []): QueuesResponse {
  return {
    queues,
    bindings: [
      { binding: "CHAT", providers: ["chat-a", "chat-b"] },
      { binding: "IMAGEGEN", providers: [] },
    ],
    kinds: KINDS,
  };
}

describe("paths", () => {
  it("encode both parts", () => {
    expect(queuePath("IMAGEGEN", "image")).toBe("/queues/IMAGEGEN/image");
    expect(queuePath("IMAGEGEN", "a/b")).toBe("/queues/IMAGEGEN/a%2Fb");
    expect(queueApiPath("IMAGEGEN", "a/b")).toBe("/api/queues/IMAGEGEN/a%2Fb");
  });
});

describe("queue form", () => {
  const FULL = {
    limit: 2,
    maxWaiting: 10,
    keepaliveWaitS: 300,
    plainWaitS: 45,
    levelUpS: 60,
    holdS: 30,
  };

  it("does not change settings that go to the form and back", () => {
    expect(fromQueueForm(toQueueForm(FULL))).toEqual(FULL);
    expect(fromQueueForm(toQueueForm({ limit: 3 }))).toEqual({ limit: 3 });
  });

  it("shows unset fields as empty", () => {
    expect(toQueueForm({ limit: 3, holdS: 0 })).toEqual({
      limit: "3",
      maxWaiting: "",
      keepaliveWaitS: "",
      plainWaitS: "",
      levelUpS: "",
      holdS: "0",
    });
    expect(Object.values(toQueueForm(null))).toEqual(Array(6).fill(""));
  });

  it("leaves out blank optional fields and keeps a hold of 0", () => {
    const form = { ...toQueueForm(null), limit: "1", holdS: "0" };
    expect(fromQueueForm(form)).toEqual({ limit: 1, holdS: 0 });
    expect(fromQueueForm({ ...form, maxWaiting: "  " })).toEqual({
      limit: 1,
      holdS: 0,
    });
  });

  it.each([
    ["maxWaiting", "abc"],
    ["holdS", "-"],
    ["levelUpS", "1.5"],
    ["limit", ""],
    ["limit", "x"],
  ] as const)("sends %s %j for the API to refuse", (field, text) => {
    const form = { ...toQueueForm({ limit: 1 }), [field]: text };
    // Through JSON, as the request sends it.
    const body = JSON.parse(JSON.stringify(fromQueueForm(form))) as unknown;
    expect(parseQueueInput(body)).toEqual({
      error: expect.stringContaining(`${field} must be a whole number`),
    });
  });

  it.each(QUEUE_FIELDS)("uses the API's range for $field", (f) => {
    const parse = (value: number) =>
      parseQueueInput({ limit: 1, [f.field]: value });
    expect(parse(f.min)).not.toHaveProperty("error");
    expect(parse(f.max)).not.toHaveProperty("error");
    expect(parse(f.min - 1)).toHaveProperty("error");
    expect(parse(f.max + 1)).toHaveProperty("error");
  });

  it("has every field once", () => {
    expect(QUEUE_FIELDS.map((f) => f.field).sort()).toEqual(
      Object.keys(FULL).sort(),
    );
  });

  it("keeps only the fields that differ from the saved ones", () => {
    const saved = toQueueForm({ limit: 1, holdS: 30 });
    const one = editQueueForm({}, saved, "holdS", "");
    expect(one).toEqual({ holdS: "" });
    const two = editQueueForm(one, saved, "limit", "2");
    expect(two).toEqual({ holdS: "", limit: "2" });
    expect(editQueueForm(two, saved, "holdS", "30")).toEqual({ limit: "2" });
  });
});

describe("queueInputToSave", () => {
  it("applies the edits to the latest saved settings", () => {
    const latest = response([
      queue("CHAT", "chat", { limit: 4, holdS: 60, levelUpS: 30 }),
    ]);
    expect(
      queueInputToSave(
        latest,
        "CHAT",
        "chat",
        { limit: "2", levelUpS: "" },
        false,
      ),
    ).toEqual({ limit: 2, holdS: 60 });
  });

  it("builds a new queue from the edits alone", () => {
    expect(
      queueInputToSave(response(), "CHAT", "chat", { limit: "2" }, true),
    ).toEqual({ limit: 2 });
  });

  it("refuses when the queue was added or removed in the meantime", () => {
    expect(() =>
      queueInputToSave(
        response([queue("CHAT", "chat")]),
        "CHAT",
        "chat",
        { limit: "2" },
        true,
      ),
    ).toThrow("added in the meantime");
    expect(() =>
      queueInputToSave(response(), "CHAT", "chat", { holdS: "2" }, false),
    ).toThrow("removed in the meantime");
  });
});

describe("saved queues", () => {
  it("finds a queue by binding and kind", () => {
    const data = response([queue("CHAT", "chat"), queue("CHAT", "image")]);
    expect(findQueue(data, "CHAT", "image")).toBe(data.queues[1]);
    expect(findQueue(data, "IMAGEGEN", "image")).toBeUndefined();
  });

  it("replaces or adds a saved queue and drops a removed one", () => {
    const data = response([queue("CHAT", "chat"), queue("CHAT", "image")]);
    const changed = queue("CHAT", "chat", { limit: 5 });
    const replaced = withSavedQueue(data, changed);
    expect(replaced.queues).toHaveLength(2);
    expect(findQueue(replaced, "CHAT", "chat")).toEqual(changed);

    const { allowed: _allowed, ...saved } = queue("IMAGEGEN", "image");
    const added = withSavedQueue(data, saved);
    expect(findQueue(added, "IMAGEGEN", "image")).toEqual({
      ...saved,
      allowed: true,
    });

    expect(withoutQueue(data, "CHAT", "chat").queues).toEqual([data.queues[1]]);
  });
});

describe("queueAvailability", () => {
  const { bindings } = response();

  it("tells a usable queue from one that is not", () => {
    const of = (binding: string, allowed: boolean) =>
      queueAvailability({ binding, allowed }, bindings);
    expect(of("CHAT", true)).toBe("ok");
    expect(of("IMAGEGEN", true)).toBe("not-connected");
    expect(of("OTHER", true)).toBe("not-connected");
    expect(of("CHAT", false)).toBe("not-allowed");
    expect(of("IMAGEGEN", false)).toBe("not-allowed");
  });
});

describe("adding a queue", () => {
  it("offers only the kinds without a queue on that binding", () => {
    const queues = [queue("CHAT", "chat"), queue("IMAGEGEN", "image")];
    const kinds = (binding: string) =>
      freeKinds(binding, KINDS, queues).map((k) => k.kind);
    expect(kinds("CHAT")).toEqual(["image"]);
    expect(kinds("IMAGEGEN")).toEqual(["chat"]);
    expect(kinds("OTHER")).toEqual(["chat", "image"]);
  });

  it("offers only the bindings that still have a free kind", () => {
    const data = response([queue("CHAT", "chat"), queue("CHAT", "image")]);
    expect(addableBindings(data).map((b) => b.binding)).toEqual(["IMAGEGEN"]);
  });

  it("explains why a queue cannot be added", () => {
    expect(addBlocker(response(), "CHAT", "chat")).toBeNull();
    expect(addBlocker(response(), "IMAGEGEN", "image")).toBeNull();
    expect(addBlocker(response(), "CHAT", "retired")).toContain("retired");
    expect(addBlocker(response(), "OTHER", "chat")).toContain("OTHER");
  });
});

describe("labels", () => {
  it("names the outcomes", () => {
    expect(
      (["granted", "timeout", "full", "left", "bypassed"] as const).map(
        outcomeLabel,
      ),
    ).toEqual([
      "Got a place",
      "Timed out",
      "Queue full",
      "Left while waiting",
      "Skipped queue",
    ]);
  });

  it("names the key", () => {
    expect(keyLabel({ apiKeyId: "k1", keyName: "batch" })).toBe("batch");
    expect(keyLabel({ apiKeyId: "k1", keyName: null })).toBe("Deleted key");
    expect(keyLabel({ apiKeyId: null, keyName: null })).toBe("No API key");
  });

  it("uses the API's kind label, or the raw name of an unknown kind", () => {
    expect(kindLabel("image", KINDS)).toBe("Image");
    expect(kindLabel("retired", KINDS)).toBe("retired");
    expect(kindLabel("image", undefined)).toBe("image");
  });

  it("names a backend by its providers, or by its binding", () => {
    const { bindings } = response();
    expect(backendName("CHAT", bindings)).toBe("chat-a, chat-b");
    expect(backendName("IMAGEGEN", bindings)).toBe("IMAGEGEN");
    expect(backendName("OTHER", bindings)).toBe("OTHER");
    expect(backendName("CHAT", undefined)).toBe("CHAT");
  });
});

describe("live calls", () => {
  function entry(patch: Partial<SchedulerEntry>): SchedulerEntry {
    return {
      id: "e",
      binding: "CHAT",
      kind: "chat",
      keyName: null,
      model: "m",
      label: "Chat",
      state: "running",
      priority: "normal",
      effectivePriority: "normal",
      position: 0,
      arrivedAt: 1_000,
      grantedAt: null,
      ...patch,
    };
  }

  it("counts the calls of one queue; a queue without calls is idle", () => {
    const chat = {
      binding: "CHAT",
      kind: "chat",
      limit: 2,
      running: 1,
      waiting: 3,
      held: 1,
    };
    const state: SchedulerState = { queues: [chat], entries: [] };
    expect(queueCounts(state, "CHAT", "chat")).toEqual(chat);
    expect(queueCounts(state, "CHAT", "image")).toEqual({
      running: 0,
      waiting: 0,
      held: 0,
    });
    expect(queueCounts(null, "CHAT", "chat")).toBeNull();
  });

  it("lists running, then waiting by position, then held calls", () => {
    const state: SchedulerState = {
      queues: [],
      entries: [
        entry({ id: "held", state: "held" }),
        entry({ id: "w2", state: "waiting", position: 2 }),
        entry({ id: "other", kind: "image" }),
        entry({ id: "elsewhere", binding: "IMAGEGEN" }),
        entry({ id: "w1", state: "waiting", position: 1 }),
        entry({ id: "run" }),
      ],
    };
    expect(queueEntries(state, "CHAT", "chat").map((e) => e.id)).toEqual([
      "run",
      "w1",
      "w2",
      "held",
    ]);
    expect(state.entries[0].id).toBe("held");
  });

  it("names the state", () => {
    expect(entryStateText(entry({}))).toBe("Running");
    expect(entryStateText(entry({ state: "held" }))).toBe("Held");
    expect(entryStateText(entry({ state: "waiting", position: 2 }))).toBe("#2");
  });

  it("times running and held calls from the grant, waiting ones from arrival", () => {
    const at = (patch: Partial<SchedulerEntry>) =>
      entryElapsedMs(entry({ grantedAt: 4_000, ...patch }), 10_000);
    expect(at({})).toBe(6_000);
    expect(at({ state: "held" })).toBe(6_000);
    expect(at({ state: "waiting", grantedAt: null })).toBe(9_000);
  });

  it("never shows a negative time when the clocks differ", () => {
    expect(entryElapsedMs(entry({ grantedAt: 4_000 }), 3_000)).toBe(0);
    expect(entryElapsedMs(entry({ state: "waiting" }), 500)).toBe(0);
  });
});

describe("waits", () => {
  it("shows 0 ms as a value and a missing wait as a dash", () => {
    expect(fmtWait(0)).toBe("0ms");
    expect(fmtWait(22_000)).toBe("22.00s");
    expect(fmtWait(95_000)).toBe("1 min 35 s");
    expect(fmtWait(null)).toBe("—");
    expect(fmtWait(undefined)).toBe("—");
  });

  it("labels the chart's axis", () => {
    expect([0, 250, 1500, 45_000].map(waitTick)).toEqual([
      "0 ms",
      "250 ms",
      "1.5 s",
      "45 s",
    ]);
  });

  it("leaves a gap for buckets without calls or without granted calls", () => {
    const stats: QueueStats = {
      calls: 1,
      granted: 1,
      timeout: 0,
      full: 0,
      left: 0,
      bypassed: 0,
      waitAvgMs: 0,
      waitP95Ms: 5,
    };
    const history: QueueHistory = {
      start: 3_600,
      end: 4 * 3_600,
      bucketSeconds: 3_600,
      totals: stats,
      series: [
        { ...stats, t: 3_600 },
        {
          ...stats,
          t: 3 * 3_600,
          granted: 0,
          timeout: 1,
          waitAvgMs: null,
          waitP95Ms: null,
        },
      ],
      byPriority: [],
      byKey: [],
      recent: [],
    };
    expect(waitPoints(history)).toEqual([
      { t: 3_600, waitAvgMs: 0, waitP95Ms: 5 },
      { t: 2 * 3_600, waitAvgMs: null, waitP95Ms: null },
      { t: 3 * 3_600, waitAvgMs: null, waitP95Ms: null },
    ]);
  });
});
