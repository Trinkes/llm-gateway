// [fork] W23: the playground trace inspector's capture, store and helpers.
import {
  chatOutput,
  displayValue,
  inputMessages,
  mergeTrace,
  outputRate,
  prettyJson,
  traceModel,
  traceOutput,
  traceParams,
  traceUsage,
  usageLabel,
  type TraceEntry,
} from "../../../dashboard/src/lib/playgroundTrace";
import {
  captureBody,
  MAX_TEXT_CHARS,
} from "../../../dashboard/src/lib/playgroundTraceCapture";
import {
  addTrace,
  clearTraces,
  getTraces,
  MAX_TRACES,
  patchTrace,
} from "../../../dashboard/src/lib/playgroundTraceStore";
import { beforeEach, describe, expect, it } from "vitest";

function entry(overrides: Partial<TraceEntry> = {}): TraceEntry {
  return {
    id: 1,
    method: "POST",
    path: "/v1/chat/completions",
    url: "https://gw.example/v1/chat/completions",
    startedAt: 0,
    request: { kind: "json", value: { model: "m" } },
    curl: "",
    state: "done",
    status: 200,
    responseHeaders: [],
    contentType: "application/json",
    firstByteMs: 10,
    firstEventMs: null,
    totalMs: 100,
    bytes: 0,
    body: { kind: "none" },
    error: null,
    ...overrides,
  };
}

function sse(...payloads: unknown[]): TraceEntry["body"] {
  return {
    kind: "events",
    events: [
      ...payloads.map((p, i) => ({ atMs: i * 10, data: JSON.stringify(p) })),
      { atMs: 999, data: "[DONE]" },
    ],
  };
}

function stream(parts: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      parts.forEach((p) =>
        c.enqueue(typeof p === "string" ? enc.encode(p) : p),
      );
      c.close();
    },
  });
}

describe("inputMessages", () => {
  it("normalises chat messages with images, tool calls and tool replies", () => {
    const e = entry({
      request: {
        kind: "json",
        value: {
          model: "m",
          messages: [
            { role: "system", content: "Be brief." },
            {
              role: "user",
              content: [
                { type: "text", text: "What is this?" },
                {
                  type: "image_url",
                  image_url: { url: "data:image/png;base64,AA" },
                },
              ],
            },
            {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "c1", function: { name: "look", arguments: '{"x":1}' } },
              ],
            },
            { role: "tool", tool_call_id: "c1", content: "a cat" },
          ],
        },
      },
    });
    const msgs = inputMessages(e);
    expect(msgs.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
    ]);
    expect(msgs[1].parts).toEqual([
      { type: "text", text: "What is this?" },
      { type: "image", src: "data:image/png;base64,AA" },
    ]);
    expect(msgs[2].toolCalls).toEqual([
      { id: "c1", name: "look", arguments: '{"x":1}' },
    ]);
    expect(msgs[3].toolCallId).toBe("c1");
  });

  it("turns a non-chat prompt, input list and files into one user message", () => {
    const form = entry({
      path: "/v1/images/edits",
      request: {
        kind: "form",
        fields: [
          ["model", "img"],
          ["prompt", "make it blue"],
          ["image[]", { fileName: "a.png" }],
          ["image[]", { fileName: "b.png" }],
        ],
      },
    });
    expect(inputMessages(form)).toEqual([
      {
        role: "user",
        parts: [
          { type: "text", text: "make it blue" },
          { type: "text", text: "📎 @a.png" },
          { type: "text", text: "📎 @b.png" },
        ],
      },
    ]);
    const embed = entry({
      request: { kind: "json", value: { model: "e", input: ["a", "b"] } },
    });
    expect(inputMessages(embed)[0].parts).toHaveLength(2);
  });
});

describe("chatOutput", () => {
  it("assembles streamed content, reasoning and tool-call fragments", () => {
    const e = entry({
      contentType: "text/event-stream",
      body: sse(
        {
          object: "chat.completion.chunk",
          model: "served",
          choices: [{ delta: { reasoning_content: "hmm " } }],
        },
        {
          object: "chat.completion.chunk",
          choices: [{ delta: { content: "Hel" } }],
        },
        {
          object: "chat.completion.chunk",
          choices: [
            {
              delta: {
                content: "lo",
                tool_calls: [
                  {
                    index: 0,
                    id: "t",
                    function: { name: "get", arguments: '{"a"' },
                  },
                ],
              },
            },
          ],
        },
        {
          object: "chat.completion.chunk",
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, function: { arguments: ":1}" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      ),
    });
    const out = chatOutput(e)!;
    expect(out.model).toBe("served");
    expect(out.finishReason).toBe("tool_calls");
    expect(out.message!.parts).toEqual([{ type: "text", text: "Hello" }]);
    expect(out.message!.reasoning).toBe("hmm ");
    expect(out.message!.toolCalls).toEqual([
      { id: "t", name: "get", arguments: '{"a":1}' },
    ]);
  });

  it("reads a non-streamed completion and ignores other replies", () => {
    const e = entry({
      body: {
        kind: "text",
        truncated: false,
        text: JSON.stringify({
          model: "m2",
          choices: [
            {
              message: { role: "assistant", content: "Hi" },
              finish_reason: "stop",
            },
          ],
        }),
      },
    });
    expect(chatOutput(e)).toEqual({
      message: { role: "assistant", parts: [{ type: "text", text: "Hi" }] },
      finishReason: "stop",
      model: "m2",
    });
    const other = entry({
      body: { kind: "text", truncated: false, text: '{"text":"olá"}' },
    });
    expect(chatOutput(other)).toBeNull();
  });
});

describe("traceOutput", () => {
  it("shows images, transcription text, other JSON and plain text", () => {
    const images = entry({
      body: {
        kind: "text",
        truncated: false,
        text: JSON.stringify({
          data: [{ b64_json: "QQ" }, { url: "javascript:alert(1)" }],
        }),
      },
    });
    expect(traceOutput(images)!.message!.parts).toEqual([
      { type: "image", src: "data:image/png;base64,QQ" },
    ]);
    const stt = entry({
      body: { kind: "text", truncated: false, text: '{"text":"olá"}' },
    });
    expect(traceOutput(stt)!.message!.parts).toEqual([
      { type: "text", text: "olá" },
    ]);
    const embed = entry({
      body: {
        kind: "text",
        truncated: false,
        text: '{"object":"list","data":[{"embedding":[1]}]}',
      },
    });
    expect(traceOutput(embed)!.message!.parts[0].type).toBe("other");
    const plain = entry({
      body: { kind: "text", truncated: false, text: "oops" },
    });
    expect(traceOutput(plain)!.message!.parts).toEqual([
      { type: "text", text: "oops" },
    ]);
    expect(traceOutput(entry({ body: { kind: "binary" } }))).toBeNull();
  });
});

describe("usage, model, params and rate", () => {
  const e = entry({
    request: {
      kind: "json",
      value: { model: "req", messages: [], temperature: 0.2, stream: true },
    },
    firstByteMs: 100,
    firstEventMs: 200,
    totalMs: 1200,
    body: sse(
      { model: "served", choices: [{ delta: { content: "x" } }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 50,
          completion_tokens_details: { reasoning_tokens: 7 },
        },
      },
    ),
  });

  it("takes usage from the last payload carrying it", () => {
    expect(traceUsage(e)).toEqual({ input: 12, output: 50, reasoning: 7 });
  });

  it("prefers the requested model and lists non-content params", () => {
    expect(traceModel(e)).toBe("req");
    expect(traceParams(e)).toEqual([
      ["temperature", 0.2],
      ["stream", true],
    ]);
  });

  it("measures output tokens per second after the first event", () => {
    expect(outputRate(e)).toBe(50);
    expect(outputRate(entry())).toBeNull();
  });
});

describe("displayValue", () => {
  it("cuts long strings and long number arrays only", () => {
    const value = displayValue({
      embedding: Array.from({ length: 1024 }, (_, i) => i),
      short: [1, 2],
      b64: "x".repeat(500),
    }) as Record<string, unknown>;
    expect(value.embedding).toEqual([
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      "…(1024 numbers)",
    ]);
    expect(value.short).toEqual([1, 2]);
    expect(String(value.b64)).toMatch(/…\(500 chars\)$/);
  });
});

describe("mergeTrace", () => {
  it("keeps a recorded error or stop when the body copy finishes", () => {
    expect(
      mergeTrace(entry({ state: "error", error: "bad" }), { state: "done" }),
    ).toMatchObject({ state: "error", error: "bad" });
    expect(
      mergeTrace(entry({ state: "stopped", error: "Stopped" }), {
        state: "streaming",
      }),
    ).toMatchObject({ state: "stopped" });
  });

  it("marks a finished 4xx/5xx reply as an error", () => {
    expect(
      mergeTrace(entry({ state: "streaming", status: 500 }), { state: "done" }),
    ).toMatchObject({ state: "error" });
    expect(
      mergeTrace(entry({ state: "streaming" }), { state: "done" }),
    ).toMatchObject({ state: "done", error: null });
  });
});

describe("captureBody", () => {
  let t = 0;
  const clock = { started: 0, now: () => (t += 5) };
  beforeEach(() => {
    t = 0;
  });

  it("records SSE events with arrival times", async () => {
    const patches: Partial<TraceEntry>[] = [];
    await captureBody(
      stream(["data: one\n\nda", "ta: two\n\n", "data: [DONE]"]),
      "text/event-stream; charset=utf-8",
      clock,
      () => false,
      (p) => patches.push(p),
    );
    const last = patches[patches.length - 1];
    expect(last.state).toBe("done");
    expect(last.body).toMatchObject({ kind: "events" });
    const events = last.body!.kind === "events" ? last.body!.events : [];
    expect(events.map((e) => e.data)).toEqual(["one", "two", "[DONE]"]);
    expect(events[0].atMs).toBeLessThan(events[1].atMs);
    expect(last.firstEventMs).toBe(events[0].atMs);
    expect(last.totalMs).toBeGreaterThan(0);
  });

  it("keeps JSON text, caps it, and only counts binary bytes", async () => {
    const patches: Partial<TraceEntry>[] = [];
    await captureBody(
      stream(["x".repeat(MAX_TEXT_CHARS), "yz"]),
      "application/json",
      clock,
      () => false,
      (p) => patches.push(p),
    );
    expect(patches.at(-1)!.body).toMatchObject({
      kind: "text",
      truncated: true,
    });

    const bin: Partial<TraceEntry>[] = [];
    await captureBody(
      stream([new Uint8Array(300), new Uint8Array(200)]),
      "audio/wav",
      clock,
      () => false,
      (p) => bin.push(p),
    );
    expect(bin.at(-1)).toMatchObject({ bytes: 500, body: { kind: "binary" } });
  });

  it("reports a stop when the read fails after an abort", async () => {
    const failing = new ReadableStream<Uint8Array>({
      pull(c) {
        c.error(new Error("aborted"));
      },
    });
    const patches: Partial<TraceEntry>[] = [];
    await captureBody(
      failing,
      "text/event-stream",
      clock,
      () => true,
      (p) => patches.push(p),
    );
    expect(patches.at(-1)).toMatchObject({
      state: "stopped",
      error: "Stopped",
    });
  });
});

describe("trace store", () => {
  beforeEach(() => clearTraces());

  it("adds newest first, patches by id and caps the list", () => {
    const { id: _id, ...init } = entry();
    const a = addTrace(init);
    const b = addTrace(init);
    expect(getTraces().map((e) => e.id)).toEqual([b, a]);
    patchTrace(a, (e) => ({ status: (e.status ?? 0) + 1 }));
    expect(getTraces()[1].status).toBe(201);
    for (let i = 0; i < MAX_TRACES + 5; i++) addTrace(init);
    expect(getTraces()).toHaveLength(MAX_TRACES);
  });
});

describe("prettyJson", () => {
  it("keeps number arrays on one line and indents the rest", () => {
    expect(
      prettyJson({ a: [1, 2.5, null], b: { c: "x" }, d: [], e: [{}] }),
    ).toBe(
      '{\n  "a": [1, 2.5, null],\n  "b": {\n    "c": "x"\n  },\n  "d": [],\n  "e": [\n    {}\n  ]\n}',
    );
  });

  it("breaks long string arrays over lines", () => {
    const long = ["x".repeat(50), "y".repeat(50)];
    expect(prettyJson(long)).toBe(`[\n  "${long[0]}",\n  "${long[1]}"\n]`);
    expect(prettyJson(["a", "b"])).toBe('["a", "b"]');
  });
});

describe("usageLabel", () => {
  it("shows in→out, or input only when there is no output", () => {
    expect(usageLabel({ input: 3, output: 4, reasoning: null })).toBe(
      "3→4 tok",
    );
    expect(usageLabel({ input: 5, output: null, reasoning: null })).toBe(
      "5 tok",
    );
  });
});
