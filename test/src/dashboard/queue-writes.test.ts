// [fork] W31: saves and removals of one queue against a fake server, with the
// installed query-core. Requests wait until a test lets them reach the server,
// so each order of events is exact.
import type {
  QueueInput,
  QueuesResponse,
} from "../../../dashboard/src/lib/api";
import {
  isWritingQueue,
  QUEUES_QUERY,
  removeQueueOptions,
  saveQueueOptions,
  startQueueWrite,
  type QueueSave,
  type QueueTarget,
} from "../../../dashboard/src/lib/queueWrites";
import { findQueue } from "../../../dashboard/src/lib/queues";
import {
  MutationObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/query-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CHAT: QueueTarget = { binding: "CHAT", kind: "chat" };
const IMAGE: QueueTarget = { binding: "CHAT", kind: "image" };
const EDIT: QueueSave = { ...CHAT, edits: { limit: "5" }, isNew: false };
const ADD: QueueSave = { ...CHAT, edits: { limit: "5" }, isNew: true };

type Handler = () => Response;

interface PendingRequest {
  method: string;
  /** The server handles it now; `status` makes it fail without any effect. */
  handle: (status?: number) => Promise<void>;
  /** The server handles it now, but the answer waits for the returned call. */
  handleLate: () => () => Promise<void>;
}

/** Runs everything that does not wait for a request, without real waiting. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

class FakeServer {
  readonly saved = new Map<string, QueueInput>();
  /** Every request sent, handled or not. */
  readonly sent: string[] = [];
  readonly pending: PendingRequest[] = [];

  response(): QueuesResponse {
    return {
      queues: [...this.saved].map(([key, input]) => {
        const [binding, kind] = key.split("/");
        return {
          binding,
          kind,
          input,
          revision: 1,
          settings: {
            maxWaiting: 100,
            keepaliveWaitS: 600,
            plainWaitS: 90,
            levelUpS: 120,
            holdS: 0,
            ...input,
          },
          allowed: true,
        };
      }),
      bindings: [{ binding: "CHAT", providers: ["chat-a"] }],
      kinds: [],
    };
  }

  fetch = (url: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? "GET";
    const key = url.replace("/api/queues", "").slice(1);
    this.sent.push(method);
    const handler: Handler = () => {
      if (method === "PUT") {
        this.saved.set(key, JSON.parse(String(init.body)) as QueueInput);
        const [binding, kind] = key.split("/");
        return Response.json({
          queue: findQueue(this.response(), binding, kind),
        });
      }
      if (method === "DELETE") {
        this.saved.delete(key);
        return Response.json({ ok: true });
      }
      return Response.json(this.response());
    };
    return new Promise((resolve) => {
      this.pending.push({
        method,
        handle: async (status) => {
          resolve(
            status
              ? Response.json({ error: "Refused" }, { status })
              : handler(),
          );
          await settle();
        },
        handleLate: () => {
          const response = handler();
          return async () => {
            resolve(response);
            await settle();
          };
        },
      });
    });
  };

  /** Takes the oldest waiting request with this method. */
  take(method: string): PendingRequest {
    const index = this.pending.findIndex((r) => r.method === method);
    if (index === -1) throw new Error(`No ${method} is waiting`);
    return this.pending.splice(index, 1)[0];
  }

  /** Handles every request, and those that follow, `first` methods first. */
  async handleAll(...first: string[]): Promise<void> {
    while (this.pending.length > 0) {
      const next = first.find((m) => this.pending.some((r) => r.method === m));
      await this.take(next ?? this.pending[0].method).handle();
    }
  }

  /** The writes that were sent and what they left behind. */
  outcome() {
    return {
      writes: this.sent.filter((m) => m !== "GET"),
      saved: Object.fromEntries(this.saved),
    };
  }
}

let server: FakeServer;
let qc: QueryClient;

beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeServer();
  server.saved.set("CHAT/chat", { limit: 1, holdS: 30 });
  vi.stubGlobal("fetch", server.fetch);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(QUEUES_QUERY.queryKey, server.response());
});

afterEach(() => {
  qc.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** What a page does: each call is a new observer, like a remounted page. */
function save(write: QueueSave) {
  const observer = new MutationObserver(qc, saveQueueOptions(qc));
  const started = startQueueWrite(qc, write, (w) => {
    observer.mutate(w).catch(() => {});
  });
  return { started, error: () => observer.getCurrentResult().error };
}

function remove(target: QueueTarget) {
  const observer = new MutationObserver(qc, removeQueueOptions(qc));
  const started = startQueueWrite(qc, target, (t) => {
    observer.mutate(t).catch(() => {});
  });
  return { started, error: () => observer.getCurrentResult().error };
}

const cachedQueue = () =>
  findQueue(
    qc.getQueryData<QueuesResponse>(QUEUES_QUERY.queryKey)!,
    "CHAT",
    "chat",
  );

describe("a queue's save and removal never overlap", () => {
  // The server handles the requests in the order that would bring a removed
  // queue back.
  it("sends no DELETE during a save's read", async () => {
    save(EDIT);
    await settle();
    expect(server.sent).toEqual(["GET"]);
    const removal = remove(CHAT);
    await settle();
    await server.handleAll("DELETE");
    expect(server.outcome()).toEqual({
      writes: ["PUT"],
      saved: { "CHAT/chat": { limit: 5, holdS: 30 } },
    });
    expect(removal.started).toBe(false);
    expect(removal.error()).toBeNull();
  });

  it("sends no DELETE during a save's PUT", async () => {
    save(EDIT);
    await settle();
    await server.take("GET").handle();
    expect(server.sent).toEqual(["GET", "PUT"]);
    const removal = remove(CHAT);
    await settle();
    await server.handleAll("DELETE");
    expect(server.outcome()).toEqual({
      writes: ["PUT"],
      saved: { "CHAT/chat": { limit: 5, holdS: 30 } },
    });
    expect(removal.started).toBe(false);
  });

  it.each([
    ["a save", EDIT, ["GET", "DELETE"]],
    ["an add", ADD, ["DELETE", "GET"]],
  ])("sends nothing for %s during a removal", async (_name, write, order) => {
    remove(CHAT);
    await settle();
    const blocked = save(write);
    await settle();
    await server.handleAll(...order);
    expect(server.outcome()).toEqual({ writes: ["DELETE"], saved: {} });
    expect(server.sent).toEqual(["DELETE"]);
    expect(blocked.started).toBe(false);
    expect(blocked.error()).toBeNull();
    expect(cachedQueue()).toBeUndefined();
  });

  it("sends no DELETE while the queue is being added", async () => {
    server.saved.clear();
    qc.setQueryData(QUEUES_QUERY.queryKey, server.response());
    save(ADD);
    await settle();
    const removal = remove(CHAT);
    await settle();
    await server.handleAll("DELETE");
    expect(server.outcome()).toEqual({
      writes: ["PUT"],
      saved: { "CHAT/chat": { limit: 5 } },
    });
    expect(removal.started).toBe(false);
  });

  it("starts only the first of two actions in the same tick", async () => {
    expect([save(EDIT).started, remove(CHAT).started]).toEqual([true, false]);
    await settle();
    await server.handleAll();
    expect(server.sent).toEqual(["GET", "PUT"]);

    server.sent.length = 0;
    expect([remove(CHAT).started, save(EDIT).started]).toEqual([true, false]);
    await settle();
    await server.handleAll();
    expect(server.sent).toEqual(["DELETE"]);
    expect([...server.saved]).toEqual([]);
  });

  it("does not block another queue", async () => {
    server.saved.set("CHAT/image", { limit: 2 });
    save(EDIT);
    expect(isWritingQueue(qc, CHAT)).toBe(true);
    expect(isWritingQueue(qc, IMAGE)).toBe(false);
    expect(remove(IMAGE).started).toBe(true);
    await settle();
    await server.handleAll();
    expect([...server.saved]).toEqual([["CHAT/chat", { limit: 5, holdS: 30 }]]);
  });

  it("unlocks after a save succeeds or fails", async () => {
    save(EDIT);
    await settle();
    await server.handleAll();
    expect(isWritingQueue(qc, CHAT)).toBe(false);

    // The read fails, then the PUT fails.
    const readFails = save(EDIT);
    await settle();
    await server.take("GET").handle(500);
    expect(readFails.error()?.message).toBe("Refused");
    expect(isWritingQueue(qc, CHAT)).toBe(false);

    const putFails = save(EDIT);
    await settle();
    await server.take("GET").handle();
    await server.take("PUT").handle(400);
    expect(putFails.error()?.message).toBe("Refused");
    expect(isWritingQueue(qc, CHAT)).toBe(false);
    expect(remove(CHAT).started).toBe(true);
  });

  it("unlocks after a removal fails or succeeds", async () => {
    const fails = remove(CHAT);
    await settle();
    expect(isWritingQueue(qc, CHAT)).toBe(true);
    await server.take("DELETE").handle(500);
    expect(fails.error()?.message).toBe("Refused");
    expect(isWritingQueue(qc, CHAT)).toBe(false);

    remove(CHAT);
    await settle();
    await server.take("DELETE").handle();
    expect(isWritingQueue(qc, CHAT)).toBe(false);
    expect(save(ADD).started).toBe(true);
  });
});

describe("the check before a save", () => {
  it("is not answered from the cache when a removal cancels reads", async () => {
    // Without startQueueWrite, so only the check can stop the PUT.
    const saving = new MutationObserver(qc, saveQueueOptions(qc));
    saving.mutate(EDIT).catch(() => {});
    await settle();
    const removing = new MutationObserver(qc, removeQueueOptions(qc));
    removing.mutate(CHAT).catch(() => {});
    await settle();
    await server.take("DELETE").handle();
    await server.handleAll();
    expect(server.sent).not.toContain("PUT");
    expect([...server.saved]).toEqual([]);
    expect(saving.getCurrentResult().error?.message).toContain(
      "removed in the meantime",
    );
  });

  it("does not use a read that began before it", async () => {
    const page = new QueryObserver<QueuesResponse>(qc, QUEUES_QUERY);
    const unsubscribe = page.subscribe(() => {});
    await settle();
    const answerOldRead = server.take("GET").handleLate();
    server.saved.clear(); // Someone else removes the queue.
    const saving = save(EDIT);
    await settle();
    await answerOldRead();
    await server.handleAll();
    expect(server.sent).not.toContain("PUT");
    expect([...server.saved]).toEqual([]);
    expect(saving.error()?.message).toContain("removed in the meantime");
    unsubscribe();
  });

  it.each([
    ["removed", EDIT, undefined],
    ["added", ADD, { limit: 3 }],
  ])(
    "gives the page the current settings when the queue was %s",
    async (change, write, now) => {
      if (write.isNew) server.saved.clear();
      qc.setQueryData(QUEUES_QUERY.queryKey, server.response());
      const page = new QueryObserver<QueuesResponse>(qc, {
        ...QUEUES_QUERY,
        staleTime: Infinity,
      });
      const unsubscribe = page.subscribe(() => {});
      server.saved.clear();
      if (now) server.saved.set("CHAT/chat", now);

      const saving = save(write);
      await settle();
      await server.handleAll();
      expect(saving.error()?.message).toContain(`${change} in the meantime`);
      expect(server.sent).not.toContain("PUT");
      const shown = findQueue(page.getCurrentResult().data!, "CHAT", "chat");
      expect(shown?.input).toEqual(now);
      unsubscribe();
    },
  );
});
