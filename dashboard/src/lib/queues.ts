// [fork] W31: where the queue pages live.

/** The details page of one queue; both parts are URL-encoded. */
export function queuePath(binding: string, kind: string): string {
  return `/queues/${encodeURIComponent(binding)}/${encodeURIComponent(kind)}`;
}
