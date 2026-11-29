// [fork] W31: a queue's settings, to edit or only to read.
import type {
  ConfiguredQueue,
  QueueInput,
  QueuesResponse,
  QueueSettings,
} from "../lib/api";
import {
  editQueueForm,
  QUEUE_FIELDS,
  toQueueForm,
  type QueueForm,
} from "../lib/queues";
import { useQueueWriting, useSaveQueue } from "../lib/useQueues";
import { Button, Input, Label } from "./ui";
import { useId, useState, type FormEvent } from "react";

type QueueDefaults = QueuesResponse["kinds"][number]["defaults"];

function Field({
  id,
  field: { field, label, min, max },
  value,
  defaults,
  onChange,
}: {
  id: string;
  field: (typeof QUEUE_FIELDS)[number];
  value: string;
  defaults: Partial<QueueSettings> | undefined;
  onChange: (value: string) => void;
}) {
  const required = field === "limit";
  const fallback = defaults?.[field];
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {/* The browser refuses invalid text on submit. It reports that text as
          "", which would otherwise look like a blank field. */}
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step={1}
        required={required}
        placeholder={fallback === undefined ? "" : `Default: ${fallback}`}
        aria-describedby={`${id}-range`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p id={`${id}-range`} className="mt-1 text-[11px] text-gray-400">
        {min}–{max}
        {required && ", required"}
      </p>
    </div>
  );
}

/**
 * Keeps only the fields the user changed, on top of `saved`, so a refetch
 * updates the rest and never drops an edit. Use a new `key` for another queue.
 */
export function QueueSettingsForm({
  binding,
  kind,
  saved,
  defaults,
  onSaved,
  onCancel,
}: {
  binding: string;
  kind: string;
  /** null adds a new queue. */
  saved: QueueInput | null;
  defaults: QueueDefaults | undefined;
  onSaved?: () => void;
  onCancel?: () => void;
}) {
  const id = useId();
  const [edits, setEdits] = useState<Partial<QueueForm>>({});
  const save = useSaveQueue();
  const writing = useQueueWriting(binding, kind);
  const base = toQueueForm(saved);
  const form = { ...base, ...edits };
  const unchanged = Object.keys(edits).length === 0;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (save.isPending) return;
    save.start({ binding, kind, edits, isNew: saved === null }, () => {
      setEdits({});
      onSaved?.();
    });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <fieldset
        disabled={save.isPending || writing}
        className="grid min-w-0 grid-cols-1 items-end gap-4 sm:grid-cols-2"
      >
        {QUEUE_FIELDS.map((f) => (
          <Field
            key={f.field}
            id={`${id}-${f.field}`}
            field={f}
            value={form[f.field]}
            defaults={defaults}
            onChange={(value) =>
              setEdits((current) =>
                editQueueForm(current, base, f.field, value),
              )
            }
          />
        ))}
      </fieldset>
      {save.error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
        >
          {save.error.message}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        {save.isSuccess && saved && unchanged && (
          <span role="status" className="text-xs text-gray-500">
            Saved
          </span>
        )}
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" loading={save.isPending} disabled={writing}>
          {saved ? "Save" : "Add queue"}
        </Button>
      </div>
    </form>
  );
}

/** The settings in use, for people who cannot change them. */
export function QueueSettingsList({ queue }: { queue: ConfiguredQueue }) {
  return (
    <dl className="-my-2 divide-y divide-gray-50">
      {QUEUE_FIELDS.map(({ field, label }) => (
        <div
          key={field}
          className="flex items-start justify-between gap-4 py-2 text-sm"
        >
          <dt className="text-gray-500">{label}</dt>
          <dd className="shrink-0 text-right text-gray-900">
            {queue.settings[field]}
            {queue.input[field] === undefined && (
              <span className="text-gray-400"> (default)</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
