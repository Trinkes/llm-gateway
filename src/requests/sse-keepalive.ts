// [fork] W31: lets a queued stream wait without its connection timing out.
const encoder = new TextEncoder();

interface KeepaliveOptions {
  graceMs: number;
  keepaliveMs: number;
  ctx: { waitUntil(promise: Promise<unknown>): void };
  /** The client left before `reply` settled. */
  onCancel(): void;
}

/**
 * Returns `reply` if it settles within graceMs (and rejects if it does).
 * Otherwise returns a 200 SSE response that sends keepalives until `reply`
 * settles.
 */
export async function sseWithKeepalive(
  reply: Promise<Response>,
  options: KeepaliveOptions,
): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const grace = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), options.graceMs);
  });
  try {
    const response = await Promise.race([reply, grace]);
    if (response) return response;
  } finally {
    clearTimeout(timer);
  }
  return keepaliveResponse(reply, options);
}

function keepaliveResponse(
  reply: Promise<Response>,
  { keepaliveMs, ctx, onCancel }: KeepaliveOptions,
): Response {
  let interval: ReturnType<typeof setInterval> | undefined;
  let settled = false;
  let cancelled = false;

  /** What follows the keepalives; undefined if nothing does. Never rejects. */
  const openReply = async () => {
    const response = await reply.catch((err: unknown) => {
      // As app.onError: logged, never shown. After a cancel, it is the abort's.
      if (!cancelled) console.error(err);
      return Response.json(
        { error: upstreamError("Upstream request failed") },
        { status: 502 },
      );
    });
    settled = true;
    clearInterval(interval);
    const { body } = response.ok
      ? response
      : new Response(await errorEvent(response));
    return body?.getReader();
  };
  const opened = openReply();
  // The reply is still recorded if the client leaves.
  ctx.waitUntil(opened);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const beat = () => {
        // Skipped while the client has not read the last one.
        if ((controller.desiredSize ?? 0) > 0) {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        }
      };
      beat();
      interval = setInterval(beat, keepaliveMs);
    },
    async pull(controller) {
      const reader = await opened;
      if (cancelled) return; // Already closed; same below.
      const chunk = await reader?.read();
      if (cancelled) return;
      if (!chunk || chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    cancel(reason) {
      cancelled = true;
      clearInterval(interval);
      if (!settled) onCancel();
      // Also a reply that arrives later. One that has failed cannot be cancelled.
      ctx.waitUntil(
        opened.then((reader) => reader?.cancel(reason)).catch(() => {}),
      );
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    },
  });
}

/** The status is already sent, so an error reply becomes an event. */
async function errorEvent(response: Response): Promise<string> {
  const body = await response
    .json<{ error?: unknown } | null>()
    .catch(() => null);
  const error =
    body?.error ?? upstreamError(`Upstream error (${response.status})`);
  return `data: ${JSON.stringify({ error })}\n\n`;
}

function upstreamError(message: string) {
  return {
    message,
    type: "upstream_error",
    param: null,
    code: "upstream_error",
  };
}
