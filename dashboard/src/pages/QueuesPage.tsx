// [fork] W31: the gateway's queues, with what each is doing now.
import { QueueAvailabilityBadge } from "../components/QueueAvailabilityBadge";
import { QueueSettingsForm } from "../components/QueueSettingsForm";
import {
  Button,
  Card,
  EmptyState,
  Label,
  Modal,
  Select,
  Spinner,
} from "../components/ui";
import type { QueuesResponse } from "../lib/api";
import {
  addableBindings,
  backendName,
  freeKinds,
  kindLabel,
  queueAvailability,
  queueCounts,
  queuePath,
} from "../lib/queues";
import { useQueueLive, useQueues } from "../lib/useQueues";
import { isAdminRole, useSelfRole } from "../lib/useSelfRole";
import { ListOrdered, Plus } from "lucide-react";
import { useId, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

function AddQueueForm({
  data,
  onAdded,
  onClose,
}: {
  data: QueuesResponse;
  onAdded: (binding: string, kind: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  // Picked once: a refetch must not change the choice under the user.
  const [choice, setChoice] = useState(() => {
    const binding = addableBindings(data)[0]?.binding ?? "";
    const kind = freeKinds(binding, data.kinds, data.queues)[0]?.kind ?? "";
    return { binding, kind };
  });
  const { binding, kind } = choice;
  const kinds = freeKinds(binding, data.kinds, data.queues);

  if (!binding) {
    return (
      <EmptyState
        title="No queue to add"
        description={
          data.bindings.length === 0
            ? "This organization has no backend binding it may use."
            : "Every backend already has a queue for each kind."
        }
      />
    );
  }
  return (
    <div className="space-y-4">
      <div>
        <Label id={`${id}-backend`}>Backend</Label>
        <Select
          className="w-full"
          labelledBy={`${id}-backend`}
          value={binding}
          onChange={(v) => {
            const next = v as string;
            const free = freeKinds(next, data.kinds, data.queues);
            setChoice({
              binding: next,
              kind: free.some((k) => k.kind === kind)
                ? kind
                : (free[0]?.kind ?? ""),
            });
          }}
          options={addableBindings(data).map((b) => ({
            value: b.binding,
            label:
              b.providers.length > 0
                ? `${b.providers.join(", ")} (${b.binding})`
                : `${b.binding} (not connected)`,
          }))}
        />
      </div>
      <div>
        <Label id={`${id}-kind`}>Kind</Label>
        <Select
          className="w-full"
          labelledBy={`${id}-kind`}
          value={kind}
          onChange={(v) => setChoice({ binding, kind: v as string })}
          options={kinds.map((k) => ({ value: k.kind, label: k.label }))}
        />
      </div>
      <QueueSettingsForm
        binding={binding}
        kind={kind}
        saved={null}
        defaults={data.kinds.find((k) => k.kind === kind)?.defaults}
        onSaved={() => onAdded(binding, kind)}
        onCancel={onClose}
      />
    </div>
  );
}

export function QueuesPage() {
  const navigate = useNavigate();
  const canEdit = isAdminRole(useSelfRole());
  const queues = useQueues();
  const { state } = useQueueLive();
  const [adding, setAdding] = useState(false);

  if (queues.isLoading) return <Spinner label="Loading queues…" />;
  if (!queues.data) {
    return (
      <EmptyState
        title="Could not load queues"
        description={queues.error?.message}
        action={
          <Button variant="secondary" onClick={() => void queues.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }
  const data = queues.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-gray-900">Queues</h1>
          <p className="text-sm text-gray-500">
            How many calls each backend gets at once. The rest wait, highest
            priority first.
          </p>
        </div>
        {canEdit && (
          <Button onClick={() => setAdding(true)}>
            <Plus size={15} /> Add queue
          </Button>
        )}
      </div>

      <Card>
        {data.queues.length === 0 ? (
          <EmptyState
            icon={<ListOrdered size={36} />}
            title="No queues yet"
            description="Calls go straight to the backend."
          />
        ) : (
          <div className="-m-5 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-xs uppercase tracking-wide text-gray-400">
                  <th className="px-5 py-3 font-medium">Queue</th>
                  <th className="px-5 py-3 font-medium">Binding</th>
                  <th className="px-5 py-3 text-right font-medium">
                    Running / limit
                  </th>
                  <th className="px-5 py-3 text-right font-medium">Waiting</th>
                  <th className="px-5 py-3 text-right font-medium">Held</th>
                </tr>
              </thead>
              <tbody>
                {data.queues.map((q) => {
                  const counts = queueCounts(state, q.binding, q.kind);
                  return (
                    <tr
                      key={queuePath(q.binding, q.kind)}
                      className="border-b border-gray-50 last:border-0"
                    >
                      <td className="px-5 py-3 font-medium text-gray-800">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to={queuePath(q.binding, q.kind)}
                            className="hover:text-indigo-700 hover:underline"
                          >
                            {kindLabel(q.kind, data.kinds)} ·{" "}
                            {backendName(q.binding, data.bindings)}
                          </Link>
                          <QueueAvailabilityBadge
                            availability={queueAvailability(q, data.bindings)}
                          />
                        </div>
                      </td>
                      <td className="px-5 py-3 font-mono text-xs text-gray-500">
                        {q.binding}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums">
                        {counts?.running ?? "—"} / {q.settings.limit}
                      </td>
                      <td className="px-5 py-3 text-right tabular-nums">
                        {counts?.waiting ?? "—"}
                      </td>
                      <td className="px-5 py-3 text-right tabular-nums">
                        {counts?.held ?? "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={adding} onClose={() => setAdding(false)} title="Add queue">
        <AddQueueForm
          data={data}
          onAdded={(binding, kind) => navigate(queuePath(binding, kind))}
          onClose={() => setAdding(false)}
        />
      </Modal>
    </div>
  );
}
