// [fork] W31: keepalives while a queued stream waits.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sseWithKeepalive } from "~/src/requests/sse-keepalive";

const GRACE_MS = 15_000;
const KEEPALIVE_MS = 10_000;
const KEEPALIVE = ": keepalive\n\n";

describe("sseWithKeepalive", () => {
  const pending: Promise<unknown>[] = [];
  const onCancel = vi.fn();
  let resolveReply!: (response: Response) => void;
  let rejectReply!: (error: unknown) => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    pending.length = 0;
  });
  afterEach(() => {
    const timersLeft = vi.getTimerCount();
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(timersLeft).toBe(0);
  });

  function start(): Promise<Response> {
    const reply = new Promise<Response>((resolve, reject) => {
      resolveReply = resolve;
      rejectReply = reject;
    });
    return sseWithKeepalive(reply, {
      graceMs: GRACE_MS,
      keepaliveMs: KEEPALIVE_MS,
      ctx: { waitUntil: (p) => void pending.push(p) },
      onCancel,
    });
  }

  /** As `start`, up to the 200 that ends the grace period. */
  async function startSlow(): Promise<Response> {
    const response = start();
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    return response;
  }

  /** Reads in the background; `text()` is what has arrived so far. */
  function collect(response: Response) {
    const decoder = new TextDecoder();
    const reader = response.body!.getReader();
    let text = "";
    const ended = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        text += decoder.decode(value, { stream: true });
      }
    })();
    ended.catch(() => {});
    return { text: () => text, ended, reader };
  }

  /** A reply body that the test writes; it counts reads and cancels. */
  function openBody() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const pull = vi.fn();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>(
      { start: (c) => void (controller = c), pull, cancel },
      { highWaterMark: 0 },
    );
    return { body, controller, pull, cancel };
  }

  describe("within the grace period", () => {
    it("returns the reply itself", async () => {
      const response = start();
      await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
      const reply = new Response("data: 1\n\n", {
        status: 429,
        headers: { "x-up": "1" },
      });
      resolveReply(reply);

      expect(await response).toBe(reply);
      expect(await reply.text()).toBe("data: 1\n\n");
      expect(onCancel).not.toHaveBeenCalled();
    });

    it("rejects as the reply does", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = start();
      const error = new Error("tunnel down");
      rejectReply(error);

      await expect(response).rejects.toBe(error);
      expect(logged).not.toHaveBeenCalled(); // app.onError logs it.
    });
  });

  it("sends keepalives until the reply, then its bytes", async () => {
    const response = await startSlow();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache");

    const out = collect(response);
    await vi.advanceTimersByTimeAsync(0);
    expect(out.text()).toBe(KEEPALIVE);
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS - 1);
    expect(out.text()).toBe(KEEPALIVE);
    await vi.advanceTimersByTimeAsync(1);
    expect(out.text()).toBe(KEEPALIVE.repeat(2));
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
    expect(out.text()).toBe(KEEPALIVE.repeat(3));

    const { body, controller } = openBody();
    resolveReply(new Response(body, { status: 206 }));
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS * 3);
    expect(vi.getTimerCount()).toBe(0);
    expect(out.text()).toBe(KEEPALIVE.repeat(3));

    // Split inside a character: bytes, not text.
    const bytes = new TextEncoder().encode("data: é\n\ndata: [DONE]\n\n");
    controller.enqueue(bytes.slice(0, 7));
    await vi.advanceTimersByTimeAsync(0);
    controller.enqueue(bytes.slice(7));
    controller.close();
    await out.ended;

    expect(out.text()).toBe(
      KEEPALIVE.repeat(3) + "data: é\n\ndata: [DONE]\n\n",
    );
    expect(onCancel).not.toHaveBeenCalled();
    await Promise.all(pending);
  });

  it("ends after the keepalives if the reply has no body", async () => {
    const text = (await startSlow()).text();
    resolveReply(new Response(null));

    expect(await text).toBe(KEEPALIVE);
  });

  it("queues one keepalive and no reply for a client that does not read", async () => {
    const response = await startSlow();
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS * 5);
    const { body, controller, pull } = openBody();
    resolveReply(new Response(body));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(pull).not.toHaveBeenCalled();

    controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
    controller.close();
    expect(await response.text()).toBe(KEEPALIVE + "data: 1\n\n");
  });

  describe("after the 200, sends an error event and ends", () => {
    async function eventAfter(settle: () => void): Promise<unknown> {
      const text = (await startSlow()).text();
      settle();
      const match = /^: keepalive\n\ndata: (.*)\n\n$/.exec(await text);
      await Promise.all(pending);
      return JSON.parse(match![1]);
    }

    it("with the error of an error reply", async () => {
      const error = { message: "no\nplace", type: "server_error", code: "x" };
      expect(
        await eventAfter(() =>
          resolveReply(Response.json({ error, other: 1 }, { status: 503 })),
        ),
      ).toEqual({ error });
    });

    it.each([
      ["no JSON", () => new Response("<html>", { status: 502 })],
      ["no error object", () => Response.json({}, { status: 502 })],
      ["only null", () => Response.json(null, { status: 502 })],
    ])("if the error reply has %s", async (_, makeReply) => {
      expect(await eventAfter(() => resolveReply(makeReply()))).toEqual({
        error: {
          message: "Upstream error (502)",
          type: "upstream_error",
          param: null,
          code: "upstream_error",
        },
      });
    });

    it.each([
      ["an Error", new Error("tunnel down")],
      ["another value", "tunnel down"],
    ])(
      "if the reply rejects with %s, which is only logged",
      async (_, error) => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const text = (await startSlow()).text();
        rejectReply(error);

        const sent = await text;
        expect(sent).not.toContain("tunnel down");
        expect(sent).toBe(
          KEEPALIVE +
            `data: ${JSON.stringify({
              error: {
                message: "Upstream request failed",
                type: "upstream_error",
                param: null,
                code: "upstream_error",
              },
            })}\n\n`,
        );
        expect(logged.mock.calls).toEqual([[error]]);
        await Promise.all(pending);
      },
    );
  });

  it("fails if the reply's body does", async () => {
    const out = collect(await startSlow());
    const { body, controller } = openBody();
    resolveReply(new Response(body));
    await vi.advanceTimersByTimeAsync(0);
    controller.error(new Error("reset"));

    await expect(out.ended).rejects.toThrow("reset");
    expect(onCancel).not.toHaveBeenCalled();
    await Promise.all(pending);
  });

  describe("if the client cancels", () => {
    it.each([
      ["while it reads", true],
      ["without reading", false],
    ])(
      "before the reply %s, reports it and cancels a late body",
      async (_, reads) => {
        const response = await startSlow();
        if (reads) {
          const out = collect(response);
          await vi.advanceTimersByTimeAsync(0);
          await out.reader.cancel();
        } else {
          await response.body!.cancel();
        }
        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);

        const { body, cancel } = openBody();
        resolveReply(new Response(body));
        await Promise.all(pending);
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(onCancel).toHaveBeenCalledTimes(1);
      },
    );

    it("before a reply that then fails, leaves nothing behind", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await startSlow();
      await response.body!.cancel();
      rejectReply(new Error("aborted"));

      await Promise.all(pending);
      expect(logged).not.toHaveBeenCalled();
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["during a read", true],
      ["before the first read", false],
    ])("after the reply %s, only cancels its body", async (_, reads) => {
      const response = await startSlow();
      const reader = reads
        ? collect(response).reader
        : response.body!.getReader();
      const { body, cancel } = openBody();
      resolveReply(new Response(body));
      await vi.advanceTimersByTimeAsync(0);
      await reader.cancel("bye");
      await Promise.all(pending);

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledWith("bye");
      expect(onCancel).not.toHaveBeenCalled();
    });

    it("ignores a body that cannot be cancelled", async () => {
      const response = await startSlow();
      await response.body!.cancel();
      const { body, cancel } = openBody();
      cancel.mockRejectedValue(new Error("already gone"));
      resolveReply(new Response(body));

      await Promise.all(pending);
      expect(cancel).toHaveBeenCalledTimes(1);
    });
  });
});
