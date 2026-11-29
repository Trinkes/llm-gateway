// [fork] W31: saving and removing a queue, without React.
import {
  apiGet,
  apiSend,
  type PutQueueResponse,
  type QueuesResponse,
} from "./api";
import {
  queueApiPath,
  queueInputToSave,
  withoutQueue,
  withSavedQueue,
  type QueueForm,
} from "./queues";
import type { MutationOptions, QueryClient } from "@tanstack/react-query";

export const QUEUES_QUERY = {
  queryKey: ["queues"],
  queryFn: () => apiGet<QueuesResponse>("/api/queues"),
};

export interface QueueTarget {
  binding: string;
  kind: string;
}

export interface QueueSave extends QueueTarget {
  /** Only the fields the user changed. */
  edits: Partial<QueueForm>;
  isNew: boolean;
}

// The same key for every queue: a form's queue can change while it saves, and
// a new key would make its observer drop that save. The queue is in the
// mutation's variables.
const WRITE_KEY = ["queue-write"];

/**
 * Whether this queue is being saved or removed right now. Read from the
 * mutation cache, so it also covers a write whose page was closed.
 */
export function isWritingQueue(qc: QueryClient, target: QueueTarget): boolean {
  return (
    qc.isMutating({
      mutationKey: WRITE_KEY,
      predicate: ({ state }) => {
        const write = state.variables as QueueTarget | undefined;
        return write?.binding === target.binding && write.kind === target.kind;
      },
    }) > 0
  );
}

/**
 * Starts a save or a removal unless this queue already has one: if they
 * overlap, the save's PUT can bring a removed queue back. A mutation is
 * pending as soon as it starts, so two clicks in the same tick cannot start
 * both. Returns whether it started.
 */
export function startQueueWrite<T extends QueueTarget>(
  qc: QueryClient,
  write: T,
  mutate: (write: T) => void,
): boolean {
  if (isWritingQueue(qc, write)) return false;
  mutate(write);
  return true;
}

/** Show a write at once, then read the queues again. */
async function updateQueues(
  qc: QueryClient,
  update: (data: QueuesResponse) => QueuesResponse,
): Promise<void> {
  // A read that started before the write would bring the old queues back.
  await qc.cancelQueries(QUEUES_QUERY);
  qc.setQueryData<QueuesResponse>(
    QUEUES_QUERY.queryKey,
    (data) => data && update(data),
  );
  void qc.invalidateQueries(QUEUES_QUERY);
}

export function saveQueueOptions(
  qc: QueryClient,
): MutationOptions<PutQueueResponse, Error, QueueSave> {
  return {
    mutationKey: WRITE_KEY,
    mutationFn: async ({ binding, kind, edits, isNew }) => {
      // Not the shared query: it can join an older read, and a cancelled one
      // returns the cached queues.
      const latest = await QUEUES_QUERY.queryFn();
      return apiSend<PutQueueResponse>(
        "PUT",
        queueApiPath(binding, kind),
        queueInputToSave(latest, binding, kind, edits, isNew),
      );
    },
    onSuccess: ({ queue }) =>
      updateQueues(qc, (data) => withSavedQueue(data, queue)),
    // Someone else may have added or removed it: show the current settings.
    onError: () => void qc.invalidateQueries(QUEUES_QUERY),
  };
}

export function removeQueueOptions(
  qc: QueryClient,
): MutationOptions<unknown, Error, QueueTarget> {
  return {
    mutationKey: WRITE_KEY,
    mutationFn: ({ binding, kind }) =>
      apiSend("DELETE", queueApiPath(binding, kind)),
    onSuccess: (_result, { binding, kind }) =>
      updateQueues(qc, (data) => withoutQueue(data, binding, kind)),
    // Someone else may have removed it already.
    onError: () => void qc.invalidateQueries(QUEUES_QUERY),
  };
}
