// [fork] W31: the queue's answer to a call that is never sent upstream.
const REFUSALS = {
  full: {
    status: 503,
    message: "The queue is full. Please retry later.",
    code: "queue_full",
  },
  timeout: {
    status: 503,
    message: "Waited too long in the queue. Please retry later.",
    code: "queue_timeout",
  },
  left: {
    status: 499,
    message: "Client left while waiting in the queue",
    code: "client_closed_request",
  },
} as const;

export class QueueRefusedError extends Error {
  readonly status: 503 | 499;

  constructor(readonly reason: "full" | "timeout" | "left") {
    super(REFUSALS[reason].message);
    this.name = "QueueRefusedError";
    this.status = REFUSALS[reason].status;
  }

  toBody(): {
    error: { message: string; type: "server_error"; param: null; code: string };
  } {
    const { message, code } = REFUSALS[this.reason];
    return { error: { message, type: "server_error", param: null, code } };
  }

  toResponse(): Response {
    return Response.json(this.toBody(), {
      status: this.status,
      headers: this.status === 503 ? { "Retry-After": "30" } : {},
    });
  }
}
