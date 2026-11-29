// [fork] W31: one gateway queue. Now, Settings and History load on their own,
// so each works when another fails, and all work for a removed queue.
import { QueueAvailabilityBadge } from "../components/QueueAvailabilityBadge";
import { QueueHistoryCard } from "../components/QueueHistoryCard";
import { QueueNowCard } from "../components/QueueNowCard";
import {
  QueueSettingsForm,
  QueueSettingsList,
} from "../components/QueueSettingsForm";
import {
  Badge,
  Button,
  Card,
  ConfirmModal,
  EmptyState,
  Spinner,
} from "../components/ui";
import type { QueuesResponse } from "../lib/api";
import {
  addBlocker,
  backendName,
  findQueue,
  kindLabel,
  queueAvailability,
  queuePath,
} from "../lib/queues";
import { useQueues, useQueueWriting, useRemoveQueue } from "../lib/useQueues";
import { isAdminRole, useSelfRole } from "../lib/useSelfRole";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";

function SettingsBody({
  data,
  binding,
  kind,
  canEdit,
}: {
  data: QueuesResponse;
  binding: string;
  kind: string;
  canEdit: boolean;
}) {
  const queue = findQueue(data, binding, kind);
  if (queue && !queue.allowed) {
    return (
      <p className="text-sm text-gray-600">
        This organization may no longer use this binding, so the queue can only
        be removed.
      </p>
    );
  }
  if (queue && !canEdit) return <QueueSettingsList queue={queue} />;

  const blocker = queue ? null : addBlocker(data, binding, kind);
  // One place for the form: an edit survives someone else adding or removing
  // the queue.
  return (
    <div className="space-y-4">
      {!queue && (
        <p className="text-sm text-gray-600">
          This queue is not set up, so new calls go straight to the backend.
          {canEdit && blocker && ` ${blocker}`}
        </p>
      )}
      {canEdit && !blocker && (
        <QueueSettingsForm
          binding={binding}
          kind={kind}
          saved={queue?.input ?? null}
          defaults={data.kinds.find((k) => k.kind === kind)?.defaults}
        />
      )}
    </div>
  );
}

function QueueDetail({ binding, kind }: { binding: string; kind: string }) {
  const canEdit = isAdminRole(useSelfRole());
  const queues = useQueues();
  const remove = useRemoveQueue();
  const writing = useQueueWriting(binding, kind);
  const [confirming, setConfirming] = useState(false);
  // A new key for the form, so old edits are not offered for a removed queue.
  const [removals, setRemovals] = useState(0);
  const [openedAt] = useState(() => Date.now());

  const cached = queues.data;
  const queue = cached && findQueue(cached, binding, kind);
  // Data cached before this page opened may miss a new queue, so only newer
  // data can say that it is not set up.
  const data = queue || queues.dataUpdatedAt >= openedAt ? cached : undefined;

  const backend = backendName(binding, cached?.bindings);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            to="/queues"
            className="mb-1 inline-flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-800"
          >
            <ArrowLeft size={12} /> Queues
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 break-words text-xl font-semibold text-gray-900">
              {kindLabel(kind, cached?.kinds)} · {backend}
            </h1>
            {backend !== binding && (
              <span className="break-all font-mono text-xs text-gray-400">
                {binding}
              </span>
            )}
            {data && queue && (
              <QueueAvailabilityBadge
                availability={queueAvailability(queue, data.bindings)}
              />
            )}
            {data && !queue && <Badge>Not set up</Badge>}
          </div>
        </div>
        {canEdit && queue && (
          <Button
            variant="danger"
            loading={remove.isPending}
            disabled={writing}
            onClick={() => {
              remove.reset();
              setConfirming(true);
            }}
          >
            Remove
          </Button>
        )}
      </div>

      {remove.error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
        >
          {remove.error.message}
        </div>
      )}

      <QueueNowCard
        binding={binding}
        kind={kind}
        savedLimit={queue?.settings.limit}
      />

      <Card title="Settings">
        {data ? (
          <SettingsBody
            key={removals}
            data={data}
            binding={binding}
            kind={kind}
            canEdit={canEdit}
          />
        ) : queues.error ? (
          <EmptyState
            title="Could not load settings"
            description={queues.error.message}
            action={
              <Button
                variant="secondary"
                loading={queues.isFetching}
                onClick={() => void queues.refetch()}
              >
                Try again
              </Button>
            }
          />
        ) : (
          <Spinner label="Loading settings…" />
        )}
      </Card>

      <QueueHistoryCard binding={binding} kind={kind} />

      <ConfirmModal
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          const started = remove.start({ binding, kind }, () =>
            setRemovals((n) => n + 1),
          );
          if (started) setConfirming(false);
        }}
        title="Remove queue"
        confirmLabel="Remove"
        confirmDisabled={writing}
        tone="danger"
        message={
          <p>
            Remove this queue? New calls will go straight to the backend. Calls
            already waiting will finish their wait.
          </p>
        }
      />
    </div>
  );
}

export function QueueDetailPage() {
  const { binding = "", kind = "" } = useParams();
  // Edits, dialogs and errors belong to one queue.
  return (
    <QueueDetail key={queuePath(binding, kind)} binding={binding} kind={kind} />
  );
}
