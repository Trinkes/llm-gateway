// [fork] W31: an API key's priority in the gateway queue.
import type { Priority } from "../lib/api";
import { PRIORITY_OPTIONS } from "../lib/keyPriority";
import { Label, Select } from "./ui";
import { useId } from "react";

export function KeyPriorityField({
  value,
  onChange,
}: {
  value: Priority;
  onChange: (value: Priority) => void;
}) {
  const id = useId();
  return (
    <div>
      <Label id={id}>Priority</Label>
      <Select
        className="w-full"
        labelledBy={id}
        value={value}
        onChange={(v) => onChange(v as Priority)}
        options={PRIORITY_OPTIONS}
      />
      <p className="mt-1 text-[11px] text-gray-400">
        Used when a backend has a queue. A request can ask for a lower priority,
        never a higher one.
      </p>
    </div>
  );
}
