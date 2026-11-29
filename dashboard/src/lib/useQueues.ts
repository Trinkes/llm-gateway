// [fork] W31: the queue pages' shared queries and writes.
import { apiGet, type QueueLiveResponse, type SchedulerState } from "./api";
import {
  isWritingQueue,
  QUEUES_QUERY,
  removeQueueOptions,
  saveQueueOptions,
  startQueueWrite,
  type QueueSave,
  type QueueTarget,
} from "./queueWrites";
import {
  notifyManager,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

const POLL_MS = 2000;

export function useQueues() {
  return useQuery(QUEUES_QUERY);
}

export interface QueueLive {
  loading: boolean;
  /** null when it cannot be read; older data is not shown as current. */
  state: SchedulerState | null;
  /** When `state` was read, in ms. */
  updatedAt: number;
}

/** The scheduler's state, every 2 s while the page is visible. */
export function useQueueLive(): QueueLive {
  const live = useQuery({
    queryKey: ["queues-live"],
    queryFn: () => apiGet<QueueLiveResponse>("/api/queues/live"),
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 0,
    // Another visit must not start with calls that ended long ago.
    gcTime: 0,
  });
  return {
    // Not `isLoading`: without data, that is true again during every retry.
    loading: !live.isFetched,
    state: live.isError ? null : (live.data?.state ?? null),
    updatedAt: live.dataUpdatedAt,
  };
}

/** Whether this queue is being saved or removed, from any page. */
export function useQueueWriting(binding: string, kind: string): boolean {
  const qc = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) =>
      qc.getMutationCache().subscribe(notifyManager.batchCalls(onChange)),
    [qc],
  );
  // Not useIsMutating: it keeps its old result when the queue changes.
  return useSyncExternalStore(subscribe, () =>
    isWritingQueue(qc, { binding, kind }),
  );
}

/** `start` sends nothing and returns false during another write to the queue. */
export function useSaveQueue() {
  const qc = useQueryClient();
  const save = useMutation(saveQueueOptions(qc));
  const start = (write: QueueSave, onSuccess: () => void): boolean =>
    startQueueWrite(qc, write, (w) => save.mutate(w, { onSuccess }));
  return { ...save, start };
}

/** `start` sends nothing and returns false during another write to the queue. */
export function useRemoveQueue() {
  const qc = useQueryClient();
  const remove = useMutation(removeQueueOptions(qc));
  const start = (target: QueueTarget, onSuccess: () => void): boolean =>
    startQueueWrite(qc, target, (t) => remove.mutate(t, { onSuccess }));
  return { ...remove, start };
}
