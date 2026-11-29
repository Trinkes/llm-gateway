// [fork] W31: the queue pages' shared queries and writes.
import {
  apiGet,
  apiSend,
  type PutQueueResponse,
  type QueueLiveResponse,
  type QueuesResponse,
  type SchedulerState,
} from "./api";
import {
  queueApiPath,
  queueInputToSave,
  withoutQueue,
  withSavedQueue,
  type QueueForm,
} from "./queues";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

const POLL_MS = 2000;

const QUEUES = {
  queryKey: ["queues"],
  queryFn: () => apiGet<QueuesResponse>("/api/queues"),
};

export function useQueues() {
  return useQuery(QUEUES);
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

/** Show a write at once, then read the queues again. */
async function updateQueues(
  qc: QueryClient,
  update: (data: QueuesResponse) => QueuesResponse,
): Promise<void> {
  // A read that started before the write would bring the old queues back.
  await qc.cancelQueries(QUEUES);
  qc.setQueryData<QueuesResponse>(
    QUEUES.queryKey,
    (data) => data && update(data),
  );
  void qc.invalidateQueries(QUEUES);
}

export interface QueueSave {
  binding: string;
  kind: string;
  /** Only the fields the user changed. */
  edits: Partial<QueueForm>;
  isNew: boolean;
}

export function useSaveQueue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ binding, kind, edits, isNew }: QueueSave) => {
      const latest = await qc.fetchQuery({ ...QUEUES, staleTime: 0 });
      return apiSend<PutQueueResponse>(
        "PUT",
        queueApiPath(binding, kind),
        queueInputToSave(latest, binding, kind, edits, isNew),
      );
    },
    onSuccess: ({ queue }) =>
      updateQueues(qc, (data) => withSavedQueue(data, queue)),
  });
}

export function useRemoveQueue(binding: string, kind: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend("DELETE", queueApiPath(binding, kind)),
    onSuccess: () =>
      updateQueues(qc, (data) => withoutQueue(data, binding, kind)),
    // Someone else may have removed it already.
    onError: () => void qc.invalidateQueries(QUEUES),
  });
}
